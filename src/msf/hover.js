// Hover provider for msfconsole command lines.

import { tokenAt } from './lineParser.js';

/**
 * @param {import('./knowledge.js').Knowledge} kb
 * @param {string} line
 * @param {number} character
 * @returns {string|null}  markdown hover contents, or null
 */
export function hoverCommand(kb, line, character) {
  const { verb, index, token } = tokenAt(line, character);
  const cmd = kb.commandsByName.get(verb);
  if (!cmd) return null;

  // Cursor over an option name for set/setg/etc.
  if (cmd.takesOption && index === 1 && token) {
    const opt = kb.options.find((o) => o.name.toLowerCase() === token.toLowerCase());
    if (opt) return `**${opt.name}** (datastore option) — ${opt.help}`;
  }

  // Cursor over the verb (or anywhere else on a known command): show command help.
  return `**${cmd.name}** — ${cmd.help}\n\n\`${cmd.usage}\`\n\n_dispatcher: ${cmd.dispatcher}_`;
}
