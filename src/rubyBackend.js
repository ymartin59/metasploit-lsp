// Ruby language-server bridge, backend-agnostic.
//
// Drives EITHER solargraph OR ruby-lsp as the downstream LSP for the embedded
// <ruby> regions of a resource script, behind a single virtual Ruby document
// backed by a real file in a private temp workspace (both backends resolve
// symbols by workspace). Degrades gracefully: if the process can't start or
// crashes, `available` flips to false and the host keeps serving msfconsole
// features.
//
// Backend selection & their quirks:
//   - 'solargraph' : `solargraph stdio`. No extra setup. Best local type
//     inference for the resource-script DSL (bareword methods, local vars).
//   - 'ruby-lsp'   : `ruby-lsp`. Requires BUNDLE_GEMFILE to bypass its
//     "composed bundle" (which otherwise tries a network `bundle install`).
//     We synthesize a minimal locked bundle in the temp workspace from gems
//     already installed. Strong on constants/literals + bundled RuboCop
//     diagnostics, weaker on bareword/local-var completion.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, copyFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PRISM_REPORTER = join(__dirname, '..', 'stubs', 'solargraph_prism_reporter.rb');
const MSF_TYPES = join(__dirname, '..', 'data', 'msf-framework-types.rb');
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-jsonrpc/node.js';

/** @typedef {'solargraph'|'ruby-lsp'} Backend */

const DEFAULTS = {
  solargraph: { command: 'solargraph', args: ['stdio'] },
  'ruby-lsp': { command: 'ruby-lsp', args: [] },
};

export class RubyBackend {
  /**
   * @param {Object} [opts]
   * @param {Backend} [opts.backend]   'solargraph' (default) or 'ruby-lsp'
   * @param {string} [opts.command]    override the backend binary path
   * @param {string[]} [opts.args]
   * @param {'rubocop'|'update_errors'|'prism'} [opts.solargraphReporter]
   *        Diagnostics reporter for the solargraph backend (default 'rubocop').
   * @param {(msg: string) => void} [opts.log]
   */
  constructor(opts = {}) {
    this.backend = opts.backend === 'ruby-lsp' ? 'ruby-lsp' : 'solargraph';
    const d = DEFAULTS[this.backend];
    this.command = opts.command || d.command;
    this.args = opts.args || d.args;
    const reporter = opts.solargraphReporter;
    this.solargraphReporter = ['rubocop', 'update_errors', 'prism'].includes(reporter) ? reporter : 'rubocop';
    // MSF type stub: indexed by solargraph so `framework.` resolves to real
    // Msf::Framework members (and one level of chaining). Disable with false.
    this.enableMsfTypes = opts.enableMsfTypes !== false;
    this.msfTypesFile = opts.msfTypesFile || MSF_TYPES;
    this.log = opts.log || (() => {});
    /** @type {import('node:child_process').ChildProcess|null} */
    this.proc = null;
    /** @type {import('vscode-jsonrpc').MessageConnection|null} */
    this.conn = null;
    this.available = false;
    this.version = 0;
    this.opened = false;
    this._starting = null;
    this._lastText = null;
    /** @type {Record<string,string>|null} */
    this._extraEnv = null;
    /** @type {any[]} latest diagnostics published for the virtual document */
    this.diagnostics = [];
    /** @type {((diags:any[])=>void)|null} */
    this._onDiagnostics = opts.onDiagnostics || null;

    this.workspaceDir = mkdtempSync(join(tmpdir(), `msf-rc-${this.backend}-`));
    this.virtualFile = join(this.workspaceDir, '__msf_rc_virtual__.rb');
    this.virtualUri = pathToFileURL(this.virtualFile).toString();
    this.rootUri = pathToFileURL(this.workspaceDir).toString();
    writeFileSync(this.virtualFile, '');
  }

  /** @returns {Promise<boolean>} true when ready */
  async start() {
    if (this.available) return true;
    if (this._starting) return this._starting;
    this._starting = this._doStart().finally(() => (this._starting = null));
    return this._starting;
  }

  /**
   * Backend-specific preparation.
   * @returns {boolean} ok
   */
  _prepare() {
    if (this.backend === 'ruby-lsp') return this._prepareRubyLsp();
    return this._prepareSolargraph();
  }

  /**
   * Write a .solargraph.yml selecting the diagnostics reporter. Three modes:
   *   - 'rubocop'       full RuboCop lint + style (solargraph default)
   *   - 'update_errors' solargraph's internal syntax-only reporter (lightweight)
   *   - 'prism'         our Prism reporter: syntax + basic warnings, no style
   * @returns {boolean} ok
   */
  _prepareSolargraph() {
    let yml;
    if (this.solargraphReporter === 'prism' && existsSync(PRISM_REPORTER)) {
      // `plugins:` entries are `require`d by solargraph on workspace load; the
      // reporter self-registers under the name 'prism'.
      yml = `plugins:\n  - ${JSON.stringify(PRISM_REPORTER)}\nreporters:\n  - prism\n`;
    } else if (this.solargraphReporter === 'update_errors') {
      yml = 'reporters:\n  - update_errors\n';
    } else {
      yml = 'reporters:\n  - rubocop\n  - require_not_found\n';
    }
    try {
      writeFileSync(join(this.workspaceDir, '.solargraph.yml'), yml);
    } catch (e) {
      this.log(`solargraph config write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Drop the MSF type stub into the workspace; solargraph's default include
    // (`./**/*.rb`) picks it up, so `framework.` resolves to Msf::Framework.
    if (this.enableMsfTypes && existsSync(this.msfTypesFile)) {
      try {
        copyFileSync(this.msfTypesFile, join(this.workspaceDir, 'msf_framework_types.rb'));
      } catch (e) {
        this.log(`msf types copy failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return true;
  }

  /**
   * For ruby-lsp, synthesize a locked minimal bundle so BUNDLE_GEMFILE can bypass
   * the composed-bundle network install.
   * @returns {boolean} ok
   */
  _prepareRubyLsp() {
    const gemBin = dirname(this.command);
    const pathWithGems = existsSync(gemBin) ? `${gemBin}:${process.env.PATH || ''}` : process.env.PATH || '';
    const gemfile = join(this.workspaceDir, 'Gemfile');
    writeFileSync(gemfile, 'source "https://rubygems.org"\ngem "ruby-lsp"\n');
    // Lock strictly from installed gems (offline-friendly).
    const res = spawnSync('bundle', ['lock', '--local'], {
      cwd: this.workspaceDir,
      env: { ...process.env, PATH: pathWithGems, BUNDLE_GEMFILE: gemfile },
      encoding: 'utf8',
    });
    if (res.status !== 0 || !existsSync(join(this.workspaceDir, 'Gemfile.lock'))) {
      this.log(`ruby-lsp bundle lock failed: ${(res.stderr || '').slice(0, 300)}`);
      return false;
    }
    this._extraEnv = { PATH: pathWithGems, BUNDLE_GEMFILE: gemfile };
    return true;
  }

  async _doStart() {
    try {
      if (!this._prepare()) {
        this._onExit();
        return false;
      }
      const env = this._extraEnv ? { ...process.env, ...this._extraEnv } : process.env;
      const proc = spawn(this.command, this.args, {
        cwd: this.workspaceDir,
        stdio: ['pipe', 'pipe', 'pipe'],
        env,
      });
      this.proc = proc;

      // Resolve the spawn/error race before wiring the LSP connection.
      const spawned = await new Promise((resolve) => {
        let settled = false;
        proc.once('spawn', () => {
          if (!settled) {
            settled = true;
            resolve(true);
          }
        });
        proc.once('error', (e) => {
          this.log(`${this.backend} spawn error: ${e.message}`);
          if (!settled) {
            settled = true;
            resolve(false);
          }
        });
      });
      if (!spawned) {
        this._onExit();
        return false;
      }

      proc.on('error', (e) => {
        this.log(`${this.backend} error: ${e.message}`);
        this._onExit();
      });
      proc.on('exit', (code) => {
        this.log(`${this.backend} exited: ${code}`);
        this._onExit();
      });
      proc.stderr?.on('data', () => {});

      const conn = createMessageConnection(
        new StreamMessageReader(proc.stdout),
        new StreamMessageWriter(proc.stdin),
      );
      conn.onError(() => {});
      conn.onClose(() => this._onExit());
      // Capture diagnostics for our virtual document; ignore everything else the
      // backend sends (progress, log messages, RuboCop status, ...).
      conn.onNotification('textDocument/publishDiagnostics', (params) => {
        if (params && params.uri === this.virtualUri) {
          this.diagnostics = params.diagnostics || [];
          if (this._onDiagnostics) this._onDiagnostics(this.diagnostics);
        }
      });
      conn.onNotification(() => {});
      conn.onRequest(() => null);
      conn.listen();
      this.conn = conn;

      const initResult = await conn.sendRequest('initialize', {
        processId: process.pid,
        rootUri: this.rootUri,
        workspaceFolders: [{ uri: this.rootUri, name: 'msf-rc' }],
        capabilities: {
          textDocument: {
            completion: { completionItem: { snippetSupport: false } },
            hover: { contentFormat: ['markdown', 'plaintext'] },
            definition: {},
            publishDiagnostics: {},
            diagnostic: { dynamicRegistration: false },
          },
        },
        initializationOptions: { diagnostics: true },
      });
      // Backends differ: solargraph *pushes* diagnostics, ruby-lsp exposes *pull*
      // diagnostics (textDocument/diagnostic). Record which is supported.
      this.supportsPullDiagnostics = !!initResult?.capabilities?.diagnosticProvider;
      conn.sendNotification('initialized', {});
      this.available = true;
      return true;
    } catch (e) {
      this.log(`${this.backend} init failed: ${e instanceof Error ? e.message : String(e)}`);
      this._onExit();
      return false;
    }
  }

  _onExit() {
    this.available = false;
    this.opened = false;
    this.conn = null;
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {}
      this.proc = null;
    }
  }

  /**
   * Push the latest virtual Ruby text to the backend.
   * @param {string} text
   */
  async sync(text) {
    if (!this.available || !this.conn) return;
    if (text === this._lastText) return;
    this._lastText = text;
    this.version++;
    try {
      writeFileSync(this.virtualFile, text);
    } catch {}
    const swallow = (p) => {
      if (p && typeof p.catch === 'function') p.catch(() => {});
    };
    try {
      if (!this.opened) {
        swallow(
          this.conn.sendNotification('textDocument/didOpen', {
            textDocument: { uri: this.virtualUri, languageId: 'ruby', version: this.version, text },
          }),
        );
        this.opened = true;
      } else {
        swallow(
          this.conn.sendNotification('textDocument/didChange', {
            textDocument: { uri: this.virtualUri, version: this.version },
            contentChanges: [{ text }],
          }),
        );
      }
    } catch {
      // Stream may have been destroyed if the backend exited between checks.
    }
  }

  /**
   * @param {import('./types.js').Position} vpos
   * @returns {Promise<any[]>}
   */
  async completion(vpos) {
    if (!this.available || !this.conn) return [];
    try {
      const res = await this.conn.sendRequest('textDocument/completion', {
        textDocument: { uri: this.virtualUri },
        position: vpos,
      });
      if (!res) return [];
      return Array.isArray(res) ? res : res.items || [];
    } catch {
      return [];
    }
  }

  /**
   * @param {import('./types.js').Position} vpos
   * @returns {Promise<any|null>}
   */
  async hover(vpos) {
    if (!this.available || !this.conn) return null;
    try {
      return await this.conn.sendRequest('textDocument/hover', {
        textDocument: { uri: this.virtualUri },
        position: vpos,
      });
    } catch {
      return null;
    }
  }

  /**
   * Return the current diagnostics for the virtual document, using pull if the
   * backend supports it (ruby-lsp) and falling back to the pushed set
   * (solargraph). Never throws.
   * @returns {Promise<any[]>}
   */
  async getDiagnostics() {
    if (this.supportsPullDiagnostics && this.conn) {
      try {
        const res = await this.conn.sendRequest('textDocument/diagnostic', {
          textDocument: { uri: this.virtualUri },
        });
        const items = res && Array.isArray(res.items) ? res.items : Array.isArray(res) ? res : null;
        if (items) {
          this.diagnostics = items; // cache so push/pull are read uniformly
          return items;
        }
      } catch {
        // fall through to pushed diagnostics
      }
    }
    return this.diagnostics;
  }

  async stop() {
    try {
      if (this.conn) await this.conn.sendRequest('shutdown').catch(() => {});
      if (this.conn) {
        const p = this.conn.sendNotification('exit');
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
    } catch {}
    this._onExit();
    try {
      rmSync(this.workspaceDir, { recursive: true, force: true });
    } catch {}
  }
}
