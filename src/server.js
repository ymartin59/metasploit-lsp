#!/usr/bin/env node
// LSP server entry point for Metasploit resource scripts (.rc).
// Wires the segmenter + msfconsole engine + Solargraph bridge behind a single
// language-server endpoint.

import {
  createConnection,
  TextDocuments,
  ProposedFeatures,
  TextDocumentSyncKind,
  MarkupKind,
} from 'vscode-languageserver/node.js';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { existsSync } from 'node:fs';

import { loadKnowledge } from './msf/knowledge.js';
import { analyze, completeAt, hoverAt } from './router.js';
import { toVirtual, rangeToSource } from './virtualRuby.js';
import { RubyBackend } from './rubyBackend.js';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments(TextDocument);

/** @type {import('./msf/knowledge.js').Knowledge} */
let kb;
/** @type {RubyBackend} */
let ruby;
/** @type {Map<string, import('./router.js').Analyzed>} */
const analysisCache = new Map();
/** @type {Record<string, any>} */
let settings = {};

const DEFAULT_SOLARGRAPH = '/home/yma/.local/share/gem/ruby/3.3.0/bin/solargraph';
const DEFAULT_RUBY_LSP = '/home/yma/.local/share/gem/ruby/3.3.0/bin/ruby-lsp';
const DEFAULT_MODULES = '/opt/metasploit-framework/embedded/framework/modules';

connection.onInitialize((params) => {
  settings = (params.initializationOptions && params.initializationOptions.msfRc) || {};
  const modulesDir = settings.frameworkModulesDir || (existsSync(DEFAULT_MODULES) ? DEFAULT_MODULES : null);
  kb = loadKnowledge(settings.knowledgePath, modulesDir);

  // Backend selection: 'solargraph' (default) or 'ruby-lsp'.
  const backend = settings.rubyBackend === 'ruby-lsp' ? 'ruby-lsp' : 'solargraph';
  let command;
  if (backend === 'ruby-lsp') {
    command = settings.rubyLspPath || (existsSync(DEFAULT_RUBY_LSP) ? DEFAULT_RUBY_LSP : 'ruby-lsp');
  } else {
    command = settings.solargraphPath || (existsSync(DEFAULT_SOLARGRAPH) ? DEFAULT_SOLARGRAPH : 'solargraph');
  }
  ruby = new RubyBackend({
    backend,
    command,
    // Solargraph diagnostics reporter: 'rubocop' (default), 'update_errors', 'prism'.
    solargraphReporter: settings.solargraphDiagnostics,
    // Index the generated Msf::Framework type stub so `framework.` resolves.
    enableMsfTypes: settings.enableMsfTypes,
    msfTypesFile: settings.msfTypesFile,
    log: (m) => connection.console.log(m),
    // Push backends (solargraph) deliver diagnostics asynchronously; re-publish
    // the union for the active document whenever a fresh set arrives.
    onDiagnostics: () => publishActive(),
  });
  // `enableRubyBackend` is the current flag; `enableSolargraph` kept as an alias.
  const enabled = settings.enableRubyBackend !== false && settings.enableSolargraph !== false;
  if (enabled) {
    ruby.start().then((ok) => {
      connection.console.log(`ruby backend '${backend}' available: ${ok}`);
      // The backend starts asynchronously; docs opened before it was ready were
      // never synced. Re-refresh them now so Ruby diagnostics/completion light up.
      if (ok) for (const doc of documents.all()) refresh(doc).catch(() => {});
    });
  }

  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: [' ', '/', '=', '.', ':'] },
      hoverProvider: true,
      definitionProvider: false,
    },
  };
});

// The document currently synced to the Ruby backend (backends key diagnostics by
// the shared virtual URI, so we serialize on the most-recently-refreshed doc).
/** @type {{uri: string, vdoc: import('./virtualRuby.js').VirtualDoc}|null} */
let active = null;

/**
 * @param {TextDocument} doc
 */
async function refresh(doc) {
  const text = doc.getText();
  const a = analyze(kb, text);
  analysisCache.set(doc.uri, a);
  active = { uri: doc.uri, vdoc: a.vdoc };

  // Publish host diagnostics immediately; Ruby diagnostics fold in as they arrive.
  publishActive();

  if (ruby && ruby.available) {
    await ruby.sync(a.vdoc.text);
    // Pull backends (ruby-lsp) don't push; request and fold them in now.
    if (ruby.supportsPullDiagnostics) {
      await ruby.getDiagnostics();
      publishActive();
    }
  }
}

/**
 * Publish the union of host (structural + msfconsole) and Ruby-backend diagnostics
 * for the active document, mapping Ruby ranges back to source and dropping any
 * that fall in the shim/scaffolding (false positives).
 */
function publishActive() {
  if (!active) return;
  const a = analysisCache.get(active.uri);
  if (!a) return;
  const diagnostics = [...a.structuralDiagnostics, ...a.msfDiagnostics].map(toLspDiagnostic);
  if (ruby && ruby.available) {
    for (const d of ruby.diagnostics) {
      const range = rangeToSource(active.vdoc, d.range);
      if (!range) continue; // shim/sentinel noise
      diagnostics.push({
        range,
        message: (d.message || '').split('\n')[0],
        severity: d.severity || 2,
        source: ruby.backend,
      });
    }
  }
  connection.sendDiagnostics({ uri: active.uri, diagnostics });
}

/** @param {import('./types.js').Diagnostic} d */
function toLspDiagnostic(d) {
  return { range: d.range, message: d.message, severity: d.severity, source: d.source };
}

documents.onDidChangeContent((e) => {
  refresh(e.document).catch((err) => connection.console.error(String(err)));
});
documents.onDidClose((e) => analysisCache.delete(e.document.uri));

connection.onCompletion(async (params) => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return [];
  const a = analysisCache.get(doc.uri) || analyze(kb, doc.getText());
  const lines = doc.getText().split('\n');
  const own = completeAt(kb, a.regions, lines, params.position);
  if (own !== null) return own;

  // Ruby region -> Solargraph.
  if (!ruby || !ruby.available) return [];
  const vpos = toVirtual(a.vdoc, params.position);
  if (!vpos) return [];
  await ruby.sync(a.vdoc.text);
  const items = await ruby.completion(vpos);
  return items;
});

connection.onHover(async (params) => {
  const doc = documents.get(params.textDocument.uri);
  if (!doc) return null;
  const a = analysisCache.get(doc.uri) || analyze(kb, doc.getText());
  const lines = doc.getText().split('\n');
  const res = hoverAt(kb, a.regions, lines, params.position);
  if (res === 'defer') {
    if (!ruby || !ruby.available) return null;
    const vpos = toVirtual(a.vdoc, params.position);
    if (!vpos) return null;
    await ruby.sync(a.vdoc.text);
    const h = await ruby.hover(vpos);
    if (h && h.range) {
      const sr = rangeToSource(a.vdoc, h.range);
      if (sr) h.range = sr;
    }
    return h;
  }
  if (res == null) return null;
  return { contents: { kind: MarkupKind.Markdown, value: res } };
});

connection.onShutdown(() => {
  if (ruby) ruby.stop().catch(() => {});
});

documents.listen(connection);
connection.listen();
