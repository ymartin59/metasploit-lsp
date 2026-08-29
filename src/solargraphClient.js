// Backward-compatible alias. The bridge is now backend-agnostic; see
// rubyBackend.js. SolargraphClient keeps the old name/behavior (backend fixed to
// solargraph) so existing imports keep working.

import { RubyBackend } from './rubyBackend.js';

export class SolargraphClient extends RubyBackend {
  /** @param {Object} [opts] */
  constructor(opts = {}) {
    super({ ...opts, backend: 'solargraph' });
  }
}

export { RubyBackend };
