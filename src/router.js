// Region-aware routing of LSP features for a single .rc document.
// Pure and synchronous for everything the host owns (segmentation, msfconsole,
// virtual-doc construction/mapping). Solargraph round-trips are handled by the
// server layer, which uses `toVirtual`/`rangeToSource` from virtualRuby.js.

import { segment, regionAt } from './segmenter.js';
import { buildVirtualRuby } from './virtualRuby.js';
import { completeCommand } from './msf/completion.js';
import { diagnoseCommand } from './msf/diagnostics.js';
import { hoverCommand } from './msf/hover.js';

/**
 * @typedef {Object} Analyzed
 * @property {import('./types.js').Region[]} regions
 * @property {import('./types.js').Diagnostic[]} structuralDiagnostics
 * @property {import('./types.js').Diagnostic[]} msfDiagnostics
 * @property {import('./virtualRuby.js').VirtualDoc} vdoc
 */

/**
 * Full synchronous analysis of a document: segmentation, structural + msfconsole
 * diagnostics, and the virtual Ruby document (for the Solargraph bridge).
 * @param {import('./msf/knowledge.js').Knowledge} kb
 * @param {string} text
 * @returns {Analyzed}
 */
export function analyze(kb, text) {
  const { regions, diagnostics: structuralDiagnostics } = segment(text);
  /** @type {import('./types.js').Diagnostic[]} */
  const msfDiagnostics = [];
  for (const r of regions) {
    if (r.kind === 'command') {
      for (const d of diagnoseCommand(kb, r)) msfDiagnostics.push(d);
    }
  }
  const vdoc = buildVirtualRuby(regions);
  return { regions, structuralDiagnostics, msfDiagnostics, vdoc };
}

/**
 * Synchronous completion for the msfconsole portions. Returns null when the
 * position is inside a Ruby region (the caller should defer to Solargraph).
 * @param {import('./msf/knowledge.js').Knowledge} kb
 * @param {import('./types.js').Region[]} regions
 * @param {string[]} lines
 * @param {import('./types.js').Position} p
 * @returns {import('./types.js').CompletionItem[]|null}
 */
export function completeAt(kb, regions, lines, p) {
  const region = regionAt(regions, p);
  if (!region) return [];
  if (region.kind === 'command') {
    const line = lines[p.line] ?? '';
    return completeCommand(kb, line, p.character);
  }
  if (region.kind === 'ruby') return null; // defer to Solargraph
  return [];
}

/**
 * Synchronous hover for msfconsole portions; null means "not handled here".
 * @param {import('./msf/knowledge.js').Knowledge} kb
 * @param {import('./types.js').Region[]} regions
 * @param {string[]} lines
 * @param {import('./types.js').Position} p
 * @returns {string|null|'defer'}
 */
export function hoverAt(kb, regions, lines, p) {
  const region = regionAt(regions, p);
  if (!region) return null;
  if (region.kind === 'command') return hoverCommand(kb, lines[p.line] ?? '', p.character);
  if (region.kind === 'ruby') return 'defer';
  return null;
}

export { regionAt };
