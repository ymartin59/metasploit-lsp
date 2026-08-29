// Segmenter: splits a Metasploit resource script into typed regions,
// faithfully replicating the line-by-line logic of
// Rex::Ui::Text::Resource#load_resource.
//
// Ordering in the real MSF parser:
//   1. ERB is expanded over the whole file first (we treat ERB tags as opaque
//      regions here — see specification §4.4).
//   2. Then, line by line: blank -> skip, `#...` -> comment, `<ruby ...>` opens a
//      Ruby block until `</ruby>`, everything else -> console command.

/** @typedef {import('./types.js').Region} Region */
/** @typedef {import('./types.js').Diagnostic} Diagnostic */

const RUBY_OPEN = /<ruby(?:\s+binding=(?:'(\w+)'|"(\w+)"))?\s*>/i;
const RUBY_CLOSE = /<\/ruby>/i;
const ERB_OPEN = /<%/;
const ERB_CLOSE = /%>/;

const DiagnosticSeverity = { Error: 1, Warning: 2, Information: 3, Hint: 4 };

/**
 * @param {number} line
 * @param {number} character
 * @returns {import('./types.js').Position}
 */
function pos(line, character) {
  return { line, character };
}

/**
 * Segment a document into regions plus structural diagnostics.
 * @param {string} text
 * @returns {{ regions: Region[], diagnostics: Diagnostic[] }}
 */
export function segment(text) {
  const lines = text.split('\n');
  /** @type {Region[]} */
  const regions = [];
  /** @type {Diagnostic[]} */
  const diagnostics = [];

  let i = 0;
  while (i < lines.length) {
    const raw = lines[i];
    const stripped = raw.trim();

    if (stripped.length === 0) {
      regions.push(mkRegion('blank', i, i, raw, raw, 0, raw.length));
      i++;
      continue;
    }

    if (stripped.startsWith('#')) {
      regions.push(mkRegion('comment', i, i, raw, raw, 0, raw.length));
      i++;
      continue;
    }

    const openMatch = raw.match(RUBY_OPEN);
    if (openMatch && stripped.match(/<ruby/i)) {
      const binding = openMatch[1] || openMatch[2] || null;
      const openLine = i;
      const openCol = openMatch.index ?? 0;
      const afterTag = raw.slice((openMatch.index ?? 0) + openMatch[0].length);
      if (afterTag.trim().length > 0 && !RUBY_CLOSE.test(afterTag)) {
        // MSF ignores trailing text after <ruby> on the opening line.
        diagnostics.push({
          range: { start: pos(openLine, openCol + openMatch[0].length), end: pos(openLine, raw.length) },
          message: 'Text after <ruby> on the opening line is ignored by Metasploit.',
          severity: DiagnosticSeverity.Hint,
          source: 'msf-rc',
        });
      }

      // Collect body lines until </ruby>.
      const bodyLines = [];
      let j = i + 1;
      let closed = false;
      let closeLine = -1;
      while (j < lines.length) {
        if (RUBY_CLOSE.test(lines[j])) {
          closed = true;
          closeLine = j;
          break;
        }
        bodyLines.push(lines[j]);
        j++;
      }

      const bodyStart = i + 1;
      const bodyEnd = closed ? closeLine - 1 : lines.length - 1;
      /** @type {Region} */
      const region = {
        kind: 'ruby',
        range: {
          start: pos(bodyStart, 0),
          end: pos(bodyEnd, bodyEnd >= 0 ? (lines[bodyEnd]?.length ?? 0) : 0),
        },
        text: bodyLines.join('\n'),
        startLine: bodyStart,
        endLine: bodyEnd,
        binding,
      };
      regions.push(region);

      if (!closed) {
        diagnostics.push({
          range: { start: pos(openLine, openCol), end: pos(openLine, raw.length) },
          message: 'Unclosed <ruby> block: missing </ruby>.',
          severity: DiagnosticSeverity.Error,
          source: 'msf-rc',
        });
        i = lines.length;
      } else {
        i = closeLine + 1;
      }
      continue;
    }

    if (RUBY_CLOSE.test(raw)) {
      diagnostics.push({
        range: { start: pos(i, 0), end: pos(i, raw.length) },
        message: 'Orphan </ruby> without a matching <ruby>.',
        severity: DiagnosticSeverity.Warning,
        source: 'msf-rc',
      });
      regions.push(mkRegion('comment', i, i, raw, raw, 0, raw.length));
      i++;
      continue;
    }

    // ERB-bearing line outside a ruby block. Treat as opaque region but flag
    // an unclosed ERB tag on the same line.
    if (ERB_OPEN.test(raw)) {
      if (!ERB_CLOSE.test(raw)) {
        diagnostics.push({
          range: { start: pos(i, raw.indexOf('<%')), end: pos(i, raw.length) },
          message: 'Unclosed ERB tag (<% ... %>) on this line.',
          severity: DiagnosticSeverity.Warning,
          source: 'msf-rc',
        });
      }
      regions.push(mkRegion('erb', i, i, raw, raw, 0, raw.length));
      i++;
      continue;
    }

    // Default: msfconsole command line.
    regions.push(mkRegion('command', i, i, raw, raw, 0, raw.length));
    i++;
  }

  return { regions, diagnostics };
}

/**
 * @param {import('./types.js').RegionKind} kind
 * @param {number} startLine
 * @param {number} endLine
 * @param {string} _rawFirst
 * @param {string} text
 * @param {number} startChar
 * @param {number} endChar
 * @returns {Region}
 */
function mkRegion(kind, startLine, endLine, _rawFirst, text, startChar, endChar) {
  return {
    kind,
    range: { start: pos(startLine, startChar), end: pos(endLine, endChar) },
    text,
    startLine,
    endLine,
  };
}

/**
 * Find the region containing a given position (line-based).
 * @param {Region[]} regions
 * @param {import('./types.js').Position} p
 * @returns {Region|null}
 */
export function regionAt(regions, p) {
  for (const r of regions) {
    if (p.line >= r.startLine && p.line <= r.endLine) return r;
  }
  return null;
}

export { DiagnosticSeverity };
