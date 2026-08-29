// Shared JSDoc type definitions (no runtime code).

/**
 * @typedef {{ line: number, character: number }} Position
 * LSP-compatible zero-based position.
 */

/**
 * @typedef {{ start: Position, end: Position }} Range
 * LSP-compatible range.
 */

/**
 * @typedef {'command'|'ruby'|'erb'|'comment'|'blank'} RegionKind
 */

/**
 * @typedef {Object} Region
 * @property {RegionKind} kind
 * @property {Range} range        Range in the source document.
 * @property {string} text        The region's text (delimiters excluded for ruby/erb).
 * @property {number} startLine   First source line (inclusive, 0-based).
 * @property {number} endLine     Last source line (inclusive, 0-based).
 * @property {string|null} [binding]  For ruby regions: the binding='name' attribute, if any.
 */

/**
 * @typedef {Object} Diagnostic
 * @property {Range} range
 * @property {string} message
 * @property {1|2|3|4} severity   1=Error 2=Warning 3=Information 4=Hint (LSP DiagnosticSeverity).
 * @property {string} source
 */

/**
 * @typedef {Object} CompletionItem
 * @property {string} label
 * @property {number} [kind]      LSP CompletionItemKind.
 * @property {string} [detail]
 * @property {string} [documentation]
 * @property {string} [insertText]
 */

export {};
