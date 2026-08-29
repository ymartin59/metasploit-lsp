import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { segment } from '../src/segmenter.js';
import { buildVirtualRuby, toVirtual, toSource } from '../src/virtualRuby.js';
import { RubyBackend } from '../src/rubyBackend.js';
import { SolargraphClient } from '../src/solargraphClient.js';

const SOLARGRAPH = process.env.MSF_SOLARGRAPH || '/home/yma/.local/share/gem/ruby/3.3.0/bin/solargraph';
const RUBY_LSP = process.env.MSF_RUBY_LSP || '/home/yma/.local/share/gem/ruby/3.3.0/bin/ruby-lsp';

test(
  'solargraph backend completes DSL and member expressions',
  { skip: existsSync(SOLARGRAPH) ? false : 'solargraph not installed', timeout: 30000 },
  async () => {
    const src = ['use x', '<ruby>', 'print_st', 'framework.', '</ruby>'].join('\n');
    const vdoc = buildVirtualRuby(segment(src).regions);
    const c = new RubyBackend({ backend: 'solargraph', command: SOLARGRAPH, log: () => {} });
    const ok = await c.start();
    assert.equal(ok, true, 'solargraph starts');
    try {
      await c.sync(vdoc.text);
      await new Promise((r) => setTimeout(r, 6000));
      const dsl = await c.completion(toVirtual(vdoc, { line: 2, character: 8 }));
      assert.ok(dsl.some((i) => i.label === 'print_status'), 'shim DSL method print_status is offered');
      const member = await c.completion(toVirtual(vdoc, { line: 3, character: 10 }));
      assert.ok(member.length > 0, 'member completion after `framework.` is non-empty');
    } finally {
      await c.stop();
    }
  },
);

test(
  'ruby-lsp backend starts and answers completion (literal receiver)',
  { skip: existsSync(RUBY_LSP) ? false : 'ruby-lsp not installed', timeout: 45000 },
  async () => {
    // ruby-lsp completes statically-typed receivers (literals/constants) rather
    // than bareword DSL methods or inferred locals, so assert on a literal.
    const src = ['use x', '<ruby>', '"abc".up', '</ruby>'].join('\n');
    const vdoc = buildVirtualRuby(segment(src).regions);
    const c = new RubyBackend({ backend: 'ruby-lsp', command: RUBY_LSP, log: () => {} });
    const ok = await c.start();
    assert.equal(ok, true, 'ruby-lsp starts (composed-bundle bypass works)');
    try {
      await c.sync(vdoc.text);
      await new Promise((r) => setTimeout(r, 8000));
      const member = await c.completion(toVirtual(vdoc, { line: 2, character: 8 }));
      assert.ok(
        member.some((i) => i.label === 'upcase'),
        'ruby-lsp offers String#upcase on a literal receiver',
      );
    } finally {
      await c.stop();
    }
  },
);

test(
  'backend reports a Ruby syntax error mapped back to source',
  { skip: existsSync(SOLARGRAPH) ? false : 'solargraph not installed', timeout: 30000 },
  async () => {
    const src = ['use x', '<ruby>', 'def foo(', 'end', '</ruby>'].join('\n');
    const vdoc = buildVirtualRuby(segment(src).regions);
    const c = new RubyBackend({ backend: 'solargraph', command: SOLARGRAPH, log: () => {} });
    assert.equal(await c.start(), true);
    try {
      await c.sync(vdoc.text);
      await new Promise((r) => setTimeout(r, 6000));
      const diags = await c.getDiagnostics();
      // Every diagnostic that survives shim-filtering must map into source.
      const mapped = diags
        .map((d) => ({ d, s: toSource(vdoc, d.range.start) }))
        .filter((x) => x.s);
      assert.ok(mapped.length > 0, 'at least one source-level diagnostic');
      assert.ok(
        mapped.every((x) => x.s.line >= 2 && x.s.line <= 3),
        'diagnostics land on the <ruby> body lines, not the shim',
      );
      assert.ok(
        mapped.some((x) => /syntax|unexpected|expected/i.test(x.d.message)),
        'a syntax error is reported',
      );
    } finally {
      await c.stop();
    }
  },
);

test('backend degrades gracefully when the binary is missing', { timeout: 10000 }, async () => {
  const c = new SolargraphClient({ command: '/nonexistent/solargraph-xyz', log: () => {} });
  const ok = await c.start();
  assert.equal(ok, false, 'start reports failure');
  assert.equal(c.available, false);
  assert.deepEqual(await c.completion({ line: 0, character: 0 }), []);
  assert.equal(await c.hover({ line: 0, character: 0 }), null);
  await c.stop();
});
