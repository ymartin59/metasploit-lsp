import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segment, regionAt } from '../src/segmenter.js';

test('classifies blank, comment and command lines', () => {
  const { regions } = segment('# a comment\n\nuse auxiliary/scanner/portscan/tcp\n');
  const kinds = regions.map((r) => r.kind);
  assert.deepEqual(kinds.slice(0, 3), ['comment', 'blank', 'command']);
});

test('captures a ruby block and excludes delimiters', () => {
  const src = ['<ruby>', 'x = 1', 'print_status("hi")', '</ruby>'].join('\n');
  const { regions, diagnostics } = segment(src);
  const ruby = regions.find((r) => r.kind === 'ruby');
  assert.ok(ruby, 'ruby region present');
  assert.equal(ruby.text, 'x = 1\nprint_status("hi")');
  assert.equal(ruby.startLine, 1);
  assert.equal(ruby.endLine, 2);
  assert.equal(diagnostics.length, 0);
});

test('parses binding attribute (single and double quotes)', () => {
  const a = segment("<ruby binding='foo'>\ny=2\n</ruby>").regions.find((r) => r.kind === 'ruby');
  assert.equal(a.binding, 'foo');
  const b = segment('<ruby binding="bar">\ny=2\n</ruby>').regions.find((r) => r.kind === 'ruby');
  assert.equal(b.binding, 'bar');
});

test('flags an unclosed ruby block as an error', () => {
  const { diagnostics } = segment('<ruby>\nx = 1\n');
  const err = diagnostics.find((d) => /Unclosed <ruby>/.test(d.message));
  assert.ok(err);
  assert.equal(err.severity, 1);
});

test('flags an orphan </ruby>', () => {
  const { diagnostics } = segment('run\n</ruby>\n');
  assert.ok(diagnostics.find((d) => /Orphan/.test(d.message)));
});

test('handles multiple ruby blocks in one file', () => {
  const src = ['<ruby>', 'a=1', '</ruby>', 'use x', '<ruby>', 'b=2', '</ruby>'].join('\n');
  const ruby = segment(src).regions.filter((r) => r.kind === 'ruby');
  assert.equal(ruby.length, 2);
  assert.equal(ruby[1].startLine, 5);
});

test('regionAt finds the region for a line', () => {
  const src = ['use x', '<ruby>', 'a=1', '</ruby>'].join('\n');
  const { regions } = segment(src);
  assert.equal(regionAt(regions, { line: 0, character: 0 }).kind, 'command');
  assert.equal(regionAt(regions, { line: 2, character: 0 }).kind, 'ruby');
});

test('flags unclosed ERB on a command line', () => {
  const { diagnostics } = segment('set RHOSTS <%= targets\n');
  assert.ok(diagnostics.find((d) => /Unclosed ERB/.test(d.message)));
});
