// Virtual Ruby document builder + bidirectional position mapping.
//
// All <ruby> regions of a .rc file are concatenated into a single virtual .rb
// document, prefixed with a YARD "shim" preamble that teaches Solargraph the
// msfconsole driver DSL (framework, run_single, print_status, ...). Each ruby
// region's lines map 1:1 onto a contiguous slice of virtual lines, so position
// translation is a per-region line offset plus identity on characters.
//
// v1 uses a single shared scope (specification §4.3): over-approximates variable
// visibility but avoids false "unknown variable" positives between blocks.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

/** @typedef {import('./types.js').Region} Region */
/** @typedef {import('./types.js').Position} Position */

const __dirname = dirname(fileURLToPath(import.meta.url));

let cachedShim = null;
/** @returns {string} */
function loadShim() {
  if (cachedShim != null) return cachedShim;
  try {
    cachedShim = readFileSync(join(__dirname, '..', 'stubs', 'msf_rc_context.rb'), 'utf8');
  } catch {
    cachedShim = '# msf shim unavailable\n';
  }
  return cachedShim;
}

/**
 * @typedef {Object} MapSegment
 * @property {number} sourceStartLine  first source line of the ruby region
 * @property {number} sourceEndLine    last source line of the ruby region
 * @property {number} virtualStartLine first virtual line this region occupies
 * @property {number} virtualEndLine   last virtual line this region occupies
 */

/**
 * @typedef {Object} VirtualDoc
 * @property {string} text                 the virtual Ruby source
 * @property {MapSegment[]} segments        ordered source<->virtual line segments
 * @property {number} shimLineCount         number of preamble lines (excluded from mapping)
 */

/**
 * Build a virtual Ruby document from the ruby regions of a segmented .rc file.
 * @param {Region[]} regions
 * @returns {VirtualDoc}
 */
export function buildVirtualRuby(regions) {
  const shim = loadShim();
  const shimLines = shim.endsWith('\n') ? shim.slice(0, -1).split('\n') : shim.split('\n');
  /** @type {string[]} */
  const out = [...shimLines];
  /** @type {MapSegment[]} */
  const segments = [];

  const rubyRegions = regions.filter((r) => r.kind === 'ruby' && r.endLine >= r.startLine);

  let blockIndex = 0;
  for (const r of rubyRegions) {
    // Neutral separator preserving readability; not mapped to any source line.
    out.push(`# --- block ${blockIndex} ---`);
    const virtualStartLine = out.length; // 0-based index of the first body line to come
    const bodyLines = r.text.length === 0 ? [''] : r.text.split('\n');
    for (const bl of bodyLines) out.push(bl);
    const virtualEndLine = out.length - 1;

    segments.push({
      sourceStartLine: r.startLine,
      sourceEndLine: r.endLine,
      virtualStartLine,
      virtualEndLine,
    });
    blockIndex++;
  }

  // Trailing sentinel: Solargraph fails to build a source map when the buffer
  // ends on an incomplete token (e.g. `framework.` mid-typing), which zeroes out
  // completion for the WHOLE file. A statement after the last block gives the
  // parser something to recover to. Not mapped to any source position.
  out.push('__msf_rc_end__ = nil');

  return {
    text: out.join('\n'),
    segments,
    shimLineCount: shimLines.length,
  };
}

/**
 * Translate a source position into the virtual document, or null if the position
 * is not inside a ruby region.
 * @param {VirtualDoc} vdoc
 * @param {Position} p
 * @returns {Position|null}
 */
export function toVirtual(vdoc, p) {
  for (const seg of vdoc.segments) {
    if (p.line >= seg.sourceStartLine && p.line <= seg.sourceEndLine) {
      const delta = seg.virtualStartLine - seg.sourceStartLine;
      return { line: p.line + delta, character: p.character };
    }
  }
  return null;
}

/**
 * Translate a virtual position back to the source document, or null if it falls
 * in the shim/preamble or a separator line.
 * @param {VirtualDoc} vdoc
 * @param {Position} p
 * @returns {Position|null}
 */
export function toSource(vdoc, p) {
  for (const seg of vdoc.segments) {
    if (p.line >= seg.virtualStartLine && p.line <= seg.virtualEndLine) {
      const delta = seg.sourceStartLine - seg.virtualStartLine;
      return { line: p.line + delta, character: p.character };
    }
  }
  return null;
}

/**
 * Translate a virtual range to a source range; returns null if neither endpoint
 * maps (e.g. entirely inside the shim).
 * @param {VirtualDoc} vdoc
 * @param {import('./types.js').Range} range
 * @returns {import('./types.js').Range|null}
 */
export function rangeToSource(vdoc, range) {
  const start = toSource(vdoc, range.start);
  const end = toSource(vdoc, range.end);
  if (!start && !end) return null;
  // Clamp a missing endpoint to the other, keeping a valid range.
  return { start: start || end, end: end || start };
}
