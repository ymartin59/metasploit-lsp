import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segment } from '../src/segmenter.js';
import { buildVirtualRuby, toVirtual, toSource } from '../src/virtualRuby.js';

function vdocFor(src) {
  const { regions } = segment(src);
  return buildVirtualRuby(regions);
}

test('virtual doc includes the shim preamble and block bodies', () => {
  const vdoc = vdocFor('<ruby>\nx = framework\n</ruby>');
  assert.ok(vdoc.text.includes('def framework'), 'shim present');
  assert.ok(vdoc.text.includes('x = framework'), 'body present');
  assert.ok(vdoc.shimLineCount > 0);
});

test('position round-trips source <-> virtual inside a ruby block', () => {
  const src = ['use x', '<ruby>', 'foo = 1', 'bar = 2', '</ruby>'].join('\n');
  const vdoc = vdocFor(src);
  const srcPos = { line: 3, character: 4 }; // 'bar = 2'
  const vpos = toVirtual(vdoc, srcPos);
  assert.ok(vpos, 'maps into virtual');
  const back = toSource(vdoc, vpos);
  assert.deepEqual(back, srcPos);
});

test('toVirtual returns null outside ruby regions', () => {
  const vdoc = vdocFor('use x\n<ruby>\na=1\n</ruby>');
  assert.equal(toVirtual(vdoc, { line: 0, character: 0 }), null);
});

test('toSource returns null inside the shim preamble', () => {
  const vdoc = vdocFor('<ruby>\na=1\n</ruby>');
  assert.equal(toSource(vdoc, { line: 0, character: 0 }), null);
});

test('two blocks map to distinct, correct source lines', () => {
  const src = ['<ruby>', 'a = 1', '</ruby>', 'use x', '<ruby>', 'b = 2', '</ruby>'].join('\n');
  const vdoc = vdocFor(src);
  const v1 = toVirtual(vdoc, { line: 1, character: 0 }); // a = 1
  const v2 = toVirtual(vdoc, { line: 5, character: 0 }); // b = 2
  assert.deepEqual(toSource(vdoc, v1), { line: 1, character: 0 });
  assert.deepEqual(toSource(vdoc, v2), { line: 5, character: 0 });
  assert.notEqual(v1.line, v2.line);
});
