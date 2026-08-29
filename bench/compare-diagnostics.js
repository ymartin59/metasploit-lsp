// Diagnostics comparison of the Ruby backends (solargraph vs ruby-lsp) for the
// <ruby> regions of a resource script. Feeds identical Ruby snippets to each
// backend, collects diagnostics (push for solargraph, pull for ruby-lsp), maps
// them back to source, DROPS anything that lands in the shim/scaffolding (those
// are false positives the real server must filter), and reports counts +
// categories per scenario.
//
//   node bench/compare-diagnostics.js

import { existsSync } from 'node:fs';
process.on('unhandledRejection', () => {});
import { segment } from '../src/segmenter.js';
import { buildVirtualRuby, toSource } from '../src/virtualRuby.js';
import { RubyBackend } from '../src/rubyBackend.js';

const GEMBIN = '/home/yma/.local/share/gem/ruby/3.3.0/bin';
const BACKENDS = [
  { backend: 'solargraph', command: `${GEMBIN}/solargraph` },
  { backend: 'ruby-lsp', command: `${GEMBIN}/ruby-lsp` },
];

// Each scenario is a <ruby> block body plus what we hope a good linter catches.
const SCENARIOS = [
  {
    name: 'syntax error (unterminated def)',
    body: ['def foo(', 'end'],
    want: 'a syntax error',
    match: (d) => /syntax|unexpected|expected/i.test(d.message),
  },
  {
    name: 'unused local variable',
    body: ['unused = 42', 'print_status("hi")'],
    want: 'unused-variable lint',
    match: (d) => /unused|useless assignment/i.test(d.message),
  },
  {
    name: 'style: double quotes + extra spaces',
    body: ['print_status(  "no interp"  )'],
    want: 'style findings (RuboCop)',
    match: (d) => /quote|spacing|space/i.test(d.message),
  },
  {
    name: 'clean code (should be quiet)',
    body: ['x = framework', 'print_status(x.to_s)'],
    want: 'no source-level diagnostics',
    quiet: true,
    match: () => false,
  },
];

function sevName(s) {
  return { 1: 'Err', 2: 'Warn', 3: 'Info', 4: 'Hint' }[s] || `s${s}`;
}
function codeOf(d) {
  return (d.code && d.code.value) || d.code || '';
}

async function runScenario(cfg, sc) {
  const src = ['<ruby>', ...sc.body, '</ruby>'].join('\n');
  const vdoc = buildVirtualRuby(segment(src).regions);
  const c = new RubyBackend({ backend: cfg.backend, command: cfg.command, log: () => {} });
  const ok = await c.start();
  if (!ok) return null;
  try {
    await c.sync(vdoc.text);
    await new Promise((r) => setTimeout(r, 6000));
    const raw = await c.getDiagnostics();
    // Keep only diagnostics that map back into user source (drop shim/sentinel noise).
    const mapped = [];
    let dropped = 0;
    for (const d of raw) {
      const s = toSource(vdoc, d.range.start);
      if (!s) {
        dropped++;
        continue;
      }
      mapped.push({ sev: d.severity, code: codeOf(d), message: (d.message || '').split('\n')[0], line: s.line });
    }
    const hit = mapped.some(sc.match);
    return { mapped, dropped, hit, pull: c.supportsPullDiagnostics };
  } finally {
    await c.stop();
  }
}

async function main() {
  /** @type {Record<string, any>} */
  const results = {};
  for (const cfg of BACKENDS) {
    if (!existsSync(cfg.command)) {
      results[cfg.backend] = null;
      continue;
    }
    results[cfg.backend] = {};
    for (const sc of SCENARIOS) {
      results[cfg.backend][sc.name] = await runScenario(cfg, sc);
    }
  }

  console.log('\n=== Ruby backend DIAGNOSTICS comparison (resource-script <ruby>) ===\n');
  for (const cfg of BACKENDS) {
    const r = results[cfg.backend];
    if (!r) {
      console.log(`### ${cfg.backend} (NOT AVAILABLE)\n`);
      continue;
    }
    const anyPull = Object.values(r).find((x) => x)?.pull;
    console.log(`### ${cfg.backend}  (delivery: ${anyPull ? 'pull' : 'push'})`);
    for (const sc of SCENARIOS) {
      const res = r[sc.name];
      if (!res) {
        console.log(`  ?  ${sc.name}: backend error`);
        continue;
      }
      const wantQuiet = !!sc.quiet;
      const mark = wantQuiet ? (res.mapped.length === 0 ? '✅' : '⚠️') : res.hit ? '✅' : '❌';
      console.log(
        `  ${mark}  ${sc.name.padEnd(38)} src=${String(res.mapped.length).padStart(2)}  dropped(shim)=${res.dropped}`,
      );
      for (const d of res.mapped.slice(0, 6)) {
        console.log(`        · ${sevName(d.sev)} ${d.code} L${d.line}: ${d.message.slice(0, 62)}`);
      }
    }
    console.log('');
  }

  // Verdict matrix.
  const sg = results['solargraph'];
  const rl = results['ruby-lsp'];
  if (sg && rl) {
    console.log('scenario                                 solargraph   ruby-lsp');
    for (const sc of SCENARIOS) {
      const a = sc.quiet
        ? sg[sc.name]?.mapped.length === 0
          ? '✅ quiet'
          : `⚠️ ${sg[sc.name]?.mapped.length}`
        : sg[sc.name]?.hit
          ? '✅ caught'
          : '❌ missed';
      const b = sc.quiet
        ? rl[sc.name]?.mapped.length === 0
          ? '✅ quiet'
          : `⚠️ ${rl[sc.name]?.mapped.length}`
        : rl[sc.name]?.hit
          ? '✅ caught'
          : '❌ missed';
      console.log(`${sc.name.padEnd(38)}   ${a.padEnd(10)}  ${b}`);
    }
    console.log(
      '\nnote: solargraph runs full RuboCop (lint + style) by default; ruby-lsp ships\n' +
        'Prism-level diagnostics (syntax + basic lint) and only adds RuboCop style if\n' +
        'the workspace bundle includes rubocop + a .rubocop.yml.',
    );
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('compare-diagnostics failed:', e);
  process.exit(1);
});
