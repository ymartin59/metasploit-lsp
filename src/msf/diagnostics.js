// Diagnostics provider for msfconsole command lines.

import { analyzeLine } from './lineParser.js';

const DiagnosticSeverity = { Error: 1, Warning: 2, Information: 3, Hint: 4 };

/**
 * Produce diagnostics for a single command region (one line).
 * @param {import('./knowledge.js').Knowledge} kb
 * @param {import('../types.js').Region} region
 * @returns {import('../types.js').Diagnostic[]}
 */
export function diagnoseCommand(kb, region) {
  const line = region.text;
  const trimmed = line.trim();
  if (trimmed.length === 0) return [];

  const ctx = analyzeLine(line, line.length);
  const verb = ctx.verb;
  if (!verb) return [];

  /** @type {import('../types.js').Diagnostic[]} */
  const out = [];
  const cmd = kb.commandsByName.get(verb);

  if (!cmd) {
    const col = line.indexOf(verb);
    out.push({
      range: {
        start: { line: region.startLine, character: col },
        end: { line: region.startLine, character: col + verb.length },
      },
      message: `Unknown msfconsole command: '${verb}'.`,
      severity: DiagnosticSeverity.Warning,
      source: 'msf-rc',
    });
    return out;
  }

  // Light module-path validation for `use`.
  if (verb === 'use' && kb.modulePaths.length > 0) {
    const tokens = trimmed.split(/\s+/);
    const path = tokens[1];
    if (path && !path.includes('*') && !kb.modulePaths.includes(stripModulePrefix(path, kb))) {
      const known = kb.modulePaths.some((p) => p.endsWith(path) || p === path);
      if (!known) {
        const col = line.indexOf(path);
        out.push({
          range: {
            start: { line: region.startLine, character: col },
            end: { line: region.startLine, character: col + path.length },
          },
          message: `Module path not found in local framework: '${path}'.`,
          severity: DiagnosticSeverity.Warning,
          source: 'msf-rc',
        });
      }
    }
  }

  return out;
}

/**
 * @param {string} path
 * @param {import('./knowledge.js').Knowledge} kb
 * @returns {string}
 */
function stripModulePrefix(path, kb) {
  return path;
}

export { DiagnosticSeverity };
