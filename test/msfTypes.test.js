import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { segment } from '../src/segmenter.js';
import { buildVirtualRuby, toVirtual } from '../src/virtualRuby.js';
import { RubyBackend } from '../src/rubyBackend.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const TYPES = join(__dirname, '..', 'data', 'msf-framework-types.rb');
const SOLARGRAPH = process.env.MSF_SOLARGRAPH || '/home/yma/.local/share/gem/ruby/3.3.0/bin/solargraph';

// --- Fast checks on the generated stub and the backend wiring ---

test('generated MSF type stub declares Msf::Framework with key members', () => {
  assert.ok(existsSync(TYPES), 'data/msf-framework-types.rb exists (run scripts/generate-msf-yard.rb)');
  const src = readFileSync(TYPES, 'utf8');
  assert.match(src, /class Framework/);
  for (const m of ['def db', 'def datastore', 'def sessions', 'def modules', 'def jobs']) {
    assert.match(src, new RegExp(m), `stub has ${m}`);
  }
  // At least one documented return type is carried through for chaining.
  assert.match(src, /# @return \[Msf::FeatureManager\]/);
});

test('backend copies the MSF type stub into the workspace when enabled', () => {
  const c = new RubyBackend({ backend: 'solargraph', command: '/nonexistent', enableMsfTypes: true });
  c._prepareSolargraph();
  assert.ok(existsSync(join(c.workspaceDir, 'msf_framework_types.rb')), 'stub copied');
  c.stop();
});

test('backend omits the MSF type stub when disabled', () => {
  const c = new RubyBackend({ backend: 'solargraph', command: '/nonexistent', enableMsfTypes: false });
  c._prepareSolargraph();
  assert.ok(!existsSync(join(c.workspaceDir, 'msf_framework_types.rb')), 'stub not copied');
  c.stop();
});

// --- Bridge: framework. resolves to real Msf::Framework members ---

test(
  'framework. completes to real Msf::Framework members (not generic Object)',
  { skip: existsSync(SOLARGRAPH) ? false : 'solargraph not installed', timeout: 30000 },
  async () => {
    const src = ['use x', '<ruby>', 'framework.', '</ruby>'].join('\n');
    const vdoc = buildVirtualRuby(segment(src).regions);
    const c = new RubyBackend({ backend: 'solargraph', command: SOLARGRAPH, solargraphReporter: 'prism', log: () => {} });
    assert.equal(await c.start(), true);
    try {
      await c.sync(vdoc.text);
      await new Promise((r) => setTimeout(r, 8000));
      const labels = (await c.completion(toVirtual(vdoc, { line: 2, character: 10 }))).map((i) => i.label);
      for (const m of ['db', 'datastore', 'sessions', 'modules', 'jobs']) {
        assert.ok(labels.includes(m), `framework. offers .${m}`);
      }
    } finally {
      await c.stop();
    }
  },
);
