import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadKnowledge } from '../src/msf/knowledge.js';
import { completeCommand } from '../src/msf/completion.js';
import { diagnoseCommand } from '../src/msf/diagnostics.js';
import { hoverCommand } from '../src/msf/hover.js';
import { analyzeLine } from '../src/msf/lineParser.js';

const kb = loadKnowledge();

test('knowledge base loads commands and options', () => {
  assert.ok(kb.commands.length > 20);
  assert.ok(kb.commandsByName.has('use'));
  assert.ok(kb.options.find((o) => o.name === 'RHOSTS'));
});

test('analyzeLine identifies verb vs argument token', () => {
  assert.equal(analyzeLine('set RH', 6).verb, 'set');
  assert.equal(analyzeLine('set RH', 6).tokenIndex, 1);
  assert.equal(analyzeLine('set ', 4).currentToken, '');
  assert.equal(analyzeLine('use', 3).tokenIndex, 0);
});

test('completes command verbs by prefix', () => {
  const items = completeCommand(kb, 'se', 2);
  const labels = items.map((i) => i.label);
  assert.ok(labels.includes('set'));
  assert.ok(labels.includes('setg'));
  assert.ok(!labels.includes('use'));
});

test('completes datastore options after set', () => {
  const items = completeCommand(kb, 'set RH', 6);
  assert.ok(items.find((i) => i.label === 'RHOSTS'));
});

test('completes datastore options after setg (case-insensitive)', () => {
  const items = completeCommand(kb, 'setg rho', 8);
  assert.ok(items.find((i) => i.label === 'RHOSTS'));
});

test('module completion needs module paths (none loaded -> empty)', () => {
  const items = completeCommand(kb, 'use scanner', 11);
  assert.deepEqual(items, []); // no framework scan in this kb
});

test('diagnoses an unknown command as a warning', () => {
  const region = { kind: 'command', text: 'frobnicate now', startLine: 0, endLine: 0, range: {} };
  const diags = diagnoseCommand(kb, region);
  assert.equal(diags.length, 1);
  assert.equal(diags[0].severity, 2);
  assert.match(diags[0].message, /Unknown msfconsole command/);
});

test('does not diagnose a known command', () => {
  const region = { kind: 'command', text: 'run -j', startLine: 0, endLine: 0, range: {} };
  assert.deepEqual(diagnoseCommand(kb, region), []);
});

test('hover returns docs for a command verb', () => {
  const h = hoverCommand(kb, 'use auxiliary/x', 1);
  assert.match(h, /use/);
  assert.match(h, /module by name/i);
});

test('hover returns option docs under set argument', () => {
  const h = hoverCommand(kb, 'set RHOSTS 10.0.0.0/24', 8);
  assert.match(h, /RHOSTS/);
});
