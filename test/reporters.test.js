import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { segment } from '../src/segmenter.js';
import { buildVirtualRuby, toSource } from '../src/virtualRuby.js';
import { RubyBackend } from '../src/rubyBackend.js';

const SOLARGRAPH = process.env.MSF_SOLARGRAPH || '/home/yma/.local/share/gem/ruby/3.3.0/bin/solargraph';

// --- Fast unit tests: the generated .solargraph.yml selects the reporter ---

function ymlFor(reporter) {
  const c = new RubyBackend({ backend: 'solargraph', command: '/nonexistent', solargraphReporter: reporter });
  c._prepareSolargraph();
  const yml = readFileSync(join(c.workspaceDir, '.solargraph.yml'), 'utf8');
  c.stop(); // cleans up the temp workspace
  return yml;
}

test('rubocop reporter config (default)', () => {
  const yml = ymlFor('rubocop');
  assert.match(yml, /reporters:/);
  assert.match(yml, /- rubocop/);
});

test('update_errors reporter config', () => {
  const yml = ymlFor('update_errors');
  assert.match(yml, /- update_errors/);
  assert.doesNotMatch(yml, /rubocop/);
});

test('prism reporter config references the plugin and registers prism', () => {
  const yml = ymlFor('prism');
  assert.match(yml, /plugins:/);
  assert.match(yml, /solargraph_prism_reporter\.rb/);
  assert.match(yml, /- prism/);
});

test('unknown reporter falls back to rubocop', () => {
  const yml = ymlFor('bogus');
  assert.match(yml, /- rubocop/);
});

// --- Bridge test: the Prism reporter gives syntax + lint without style noise ---

test(
  'prism reporter: syntax + unused-var, no RuboCop style noise',
  { skip: existsSync(SOLARGRAPH) ? false : 'solargraph not installed', timeout: 30000 },
  async () => {
    // Valid-but-styley + an unused var: RuboCop would flag quotes/spacing; Prism must not.
    const src = ['use x', '<ruby>', 'unused = 42', 'print_status(  "hi"  )', '</ruby>'].join('\n');
    const vdoc = buildVirtualRuby(segment(src).regions);
    const c = new RubyBackend({
      backend: 'solargraph',
      command: SOLARGRAPH,
      solargraphReporter: 'prism',
      log: () => {},
    });
    assert.equal(await c.start(), true);
    try {
      await c.sync(vdoc.text);
      await new Promise((r) => setTimeout(r, 6000));
      const diags = (await c.getDiagnostics())
        .map((d) => ({ msg: d.message || '', s: toSource(vdoc, d.range.start) }))
        .filter((x) => x.s);
      assert.ok(
        diags.some((x) => /unused/i.test(x.msg)),
        'Prism reports the unused variable',
      );
      assert.ok(
        !diags.some((x) => /quote|spacing|space inside/i.test(x.msg)),
        'Prism does NOT emit RuboCop style findings',
      );
      assert.ok(
        diags.every((x) => x.s.line >= 2 && x.s.line <= 3),
        'diagnostics land on the <ruby> body, not the shim',
      );
    } finally {
      await c.stop();
    }
  },
);
