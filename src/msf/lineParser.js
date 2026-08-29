// Small helpers to reason about a single msfconsole command line and the
// cursor's role within it (verb vs. argument-of-verb).

/**
 * @typedef {Object} LineContext
 * @property {string} verb           first token, or '' if none yet
 * @property {number} tokenIndex     index of the token under/at the cursor (0 = verb)
 * @property {string} currentToken   the partial token at the cursor
 * @property {string} prevToken      the token immediately before the cursor (verb-aware)
 */

/**
 * Analyze a command line up to a character offset.
 * @param {string} line
 * @param {number} character  cursor column
 * @returns {LineContext}
 */
export function analyzeLine(line, character) {
  const upto = line.slice(0, character);
  // Tokens with trailing-space awareness: a trailing space means we're starting
  // a new (empty) token.
  const endsWithSpace = /\s$/.test(upto);
  const tokens = upto.split(/\s+/).filter((t) => t.length > 0);
  const verb = tokens[0] || '';

  let currentToken;
  let tokenIndex;
  if (endsWithSpace) {
    currentToken = '';
    tokenIndex = tokens.length;
  } else {
    currentToken = tokens[tokens.length - 1] || '';
    tokenIndex = Math.max(0, tokens.length - 1);
  }
  const prevToken = endsWithSpace ? (tokens[tokens.length - 1] || '') : (tokens[tokens.length - 2] || '');

  return { verb, tokenIndex, currentToken, prevToken };
}

/**
 * Locate the whitespace-delimited token under the cursor over the FULL line
 * (unlike analyzeLine, which truncates at the cursor for completion).
 * @param {string} line
 * @param {number} character
 * @returns {{ verb: string, index: number, token: string }}
 */
export function tokenAt(line, character) {
  const re = /\S+/g;
  let m;
  /** @type {{start:number,end:number,text:string}[]} */
  const spans = [];
  while ((m = re.exec(line)) !== null) {
    spans.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
  }
  const verb = spans[0]?.text || '';
  let index = -1;
  let token = '';
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    // Inclusive of the position right after the token so hovering its end works.
    if (character >= s.start && character <= s.end) {
      index = i;
      token = s.text;
      break;
    }
  }
  return { verb, index, token };
}
