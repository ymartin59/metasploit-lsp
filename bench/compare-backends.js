// Side-by-side comparison of the Ruby backends (solargraph vs ruby-lsp) for the
// resource-script DSL. Runs identical completion scenarios against each backend
// through the real bridge and reports startup latency, per-scenario latency, and
// whether the expected symbol was offered.
//
//   node bench/compare-backends.js

import { existsSync } from 'node:fs';
process.on('unhandledRejection', () => {}); // ignore late backend stream teardown
import { segment } from '../src/segmenter.js';
import { buildVirtualRuby, toVirtual } from '../src/virtualRuby.js';
import { RubyBackend } from '../src/rubyBackend.js';

const GEMBIN = '/home/yma/.local/share/gem/ruby/3.3.0/bin';
const BACKENDS = [
  { backend: 'solargraph', command: `${GEMBIN}/solargraph` },
  { backend: 'ruby-lsp', command: `${GEMBIN}/ruby-lsp` },
];

// Each scenario: a .rc source, a source position, and the label we hope to see.
const SCENARIOS = [
  {
    name: 'bareword DSL method (print_st→print_status)',
    src: ['<ruby>', 'print_st', '</ruby>'].join('\n'),
    pos: { line: 1, character: 8 },
    expect: 'print_status',
  },
  {
    name: 'local-var member (s="abc"; s.up→upcase)',
    src: ['<ruby>', 's = "abc"', 's.up', '</ruby>'].join('\n'),
    pos: { line: 2, character: 4 },
    expect: 'upcase',
  },
  {
    name: 'literal receiver ("abc".up→upcase)',
    src: ['<ruby>', '"abc".up', '</ruby>'].join('\n'),
    pos: { line: 1, character: 8 },
    expect: 'upcase',
  },
  {
    name: 'constant (Str→String)',
    src: ['<ruby>', 'Str', '</ruby>'].join('\n'),
    pos: { line: 1, character: 3 },
    expect: 'String',
  },
  {
    name: 'MSF member (framework.→db, via type stub)',
    src: ['<ruby>', 'framework.', '</ruby>'].join('\n'),
    pos: { line: 1, character: 10 },
    expect: 'db', // real Msf::Framework member, not a generic Object method
  },
];

async function runScenario(cfg, sc) {
  // Fresh backend per scenario: isolates document state and avoids re-opening the
  // same virtual URI (which some servers dislike).
  const c = new RubyBackend({ backend: cfg.backend, command: cfg.command, log: () => {} });
  const t0 = performance.now();
  const ok = await c.start();
  const startMs = performance.now() - t0;
  if (!ok) {
    await c.stop();
    return { startMs, row: { name: sc.name, count: 0, hit: false, ms: 0 } };
  }
  try {
    const vdoc = buildVirtualRuby(segment(sc.src).regions);
    await c.sync(vdoc.text);
    await new Promise((r) => setTimeout(r, 4000)); // allow indexing
    const vpos = toVirtual(vdoc, sc.pos);
    const t = performance.now();
    const items = await c.completion(vpos);
    const ms = performance.now() - t;
    const labels = items.map((i) => i.label);
    const hit = sc.expect ? labels.includes(sc.expect) : items.length > 0;
    return { startMs, row: { name: sc.name, count: items.length, hit, ms: +ms.toFixed(2) } };
  } finally {
    await c.stop();
  }
}

async function runBackend(cfg) {
  if (!existsSync(cfg.command)) {
    return { backend: cfg.backend, available: false, startMs: 0, rows: [] };
  }
  const rows = [];
  let startMs = 0;
  for (const sc of SCENARIOS) {
    const { startMs: s, row } = await runScenario(cfg, sc);
    startMs = s; // representative startup latency
    rows.push(row);
  }
  return { backend: cfg.backend, available: true, startMs: +startMs.toFixed(0), rows };
}

async function main() {
  const results = [];
  for (const cfg of BACKENDS) results.push(await runBackend(cfg));

  console.log('\n=== Ruby backend comparison (resource-script DSL) ===\n');
  for (const r of results) {
    console.log(`### ${r.backend}  ${r.available ? `(startup ${r.startMs} ms)` : '(NOT AVAILABLE)'}`);
    if (!r.available) {
      console.log('  backend unavailable — skipped\n');
      continue;
    }
    for (const row of r.rows) {
      const mark = row.hit ? '✅' : '❌';
      console.log(`  ${mark}  ${row.name.padEnd(46)} items=${String(row.count).padStart(4)}  ${row.ms} ms`);
    }
    const score = r.rows.filter((x) => x.hit).length;
    console.log(`  score: ${score}/${r.rows.length}\n`);
  }

  // Verdict summary table.
  const sg = results.find((r) => r.backend === 'solargraph');
  const rl = results.find((r) => r.backend === 'ruby-lsp');
  if (sg?.available && rl?.available) {
    console.log('scenario                                        solargraph  ruby-lsp');
    for (let i = 0; i < SCENARIOS.length; i++) {
      const a = sg.rows[i]?.hit ? '✅' : '❌';
      const b = rl.rows[i]?.hit ? '✅' : '❌';
      console.log(`${SCENARIOS[i].name.padEnd(46)}    ${a}        ${b}`);
    }
    const sgScore = sg.rows.filter((x) => x.hit).length;
    const rlScore = rl.rows.filter((x) => x.hit).length;
    console.log(`\nTOTAL${' '.repeat(41)}    ${sgScore}/${SCENARIOS.length}      ${rlScore}/${SCENARIOS.length}`);
    console.log(
      `\nverdict: ${
        sgScore > rlScore
          ? 'solargraph resolves more of the resource-script DSL'
          : rlScore > sgScore
            ? 'ruby-lsp resolves more scenarios'
            : 'tie'
      }`,
    );
  }
  process.exit(0);
}

main().catch((e) => {
  console.error('compare failed:', e);
  process.exit(1);
});
