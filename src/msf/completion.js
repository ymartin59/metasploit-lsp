// Completion provider for msfconsole command lines.

import { analyzeLine } from './lineParser.js';

// LSP CompletionItemKind subset.
const Kind = { Method: 2, Field: 5, Keyword: 14, Module: 9, Value: 12 };

/**
 * @param {import('./knowledge.js').Knowledge} kb
 * @param {string} line       the raw command line
 * @param {number} character  cursor column
 * @returns {import('../types.js').CompletionItem[]}
 */
export function completeCommand(kb, line, character) {
  const ctx = analyzeLine(line, character);

  // Position 0 (or empty line): complete verbs.
  if (ctx.tokenIndex === 0) {
    return kb.commands
      .filter((c) => c.name.startsWith(ctx.currentToken))
      .map((c) => ({
        label: c.name,
        kind: Kind.Keyword,
        detail: `${c.dispatcher} command`,
        documentation: `${c.help}\n\nUsage: ${c.usage}`,
      }));
  }

  const cmd = kb.commandsByName.get(ctx.verb);
  if (!cmd) return [];

  // After a module-taking verb (use/search): complete module paths.
  if (cmd.takesModule && ctx.tokenIndex >= 1) {
    const q = ctx.currentToken;
    const items = [];
    for (const p of kb.modulePaths) {
      if (q.length === 0 ? true : p.includes(q)) {
        items.push({ label: p, kind: Kind.Module, detail: 'module' });
        if (items.length >= 200) break; // keep completion payloads bounded
      }
    }
    return items;
  }

  // After set/setg/unset/get: complete datastore options at the first argument.
  if (cmd.takesOption && ctx.tokenIndex === 1) {
    return kb.options
      .filter((o) => o.name.toLowerCase().startsWith(ctx.currentToken.toLowerCase()))
      .map((o) => ({ label: o.name, kind: Kind.Field, detail: 'datastore option', documentation: o.help }));
  }

  return [];
}
