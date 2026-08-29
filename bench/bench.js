// Endpoint benchmark + stability check.
//
// Spawns the real LSP server over stdio (JSON-RPC), opens a resource script, and
// hammers the completion / hover / didChange endpoints, reporting latency
// percentiles and throughput and asserting stability (every request answered,
// no crashes). Solargraph is disabled by default so the numbers reflect the host
// pipeline we own; set MSF_BENCH_SOLARGRAPH=1 to include the Ruby bridge.
//
//   node bench/bench.js [iterations]

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from 'vscode-jsonrpc/node.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const ITER = Number(process.argv[2] || 2000);
const withSolargraph = process.env.MSF_BENCH_SOLARGRAPH === '1';

const DOC = readFileSync(join(root, 'test', 'fixtures', 'portscan.rc'), 'utf8');
const URI = 'file:///bench/portscan.rc';

function pct(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function summarize(name, samples) {
  const s = [...samples].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return {
    name,
    count: s.length,
    mean: +(sum / s.length).toFixed(3),
    p50: +pct(s, 50).toFixed(3),
    p95: +pct(s, 95).toFixed(3),
    p99: +pct(s, 99).toFixed(3),
    max: +s[s.length - 1].toFixed(3),
  };
}

async function main() {
  const proc = spawn(process.execPath, [join(root, 'src', 'server.js'), '--stdio'], {
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stderr.on('data', (d) => (stderr += d.toString()));
  let crashed = false;
  proc.on('exit', (code) => {
    if (code !== 0 && code !== null) crashed = true;
  });

  const conn = createMessageConnection(
    new StreamMessageReader(proc.stdout),
    new StreamMessageWriter(proc.stdin),
  );
  let diagnosticsReceived = 0;
  conn.onNotification('textDocument/publishDiagnostics', () => diagnosticsReceived++);
  conn.onError(() => {});
  conn.listen();

  const t0 = performance.now();
  await conn.sendRequest('initialize', {
    processId: process.pid,
    rootUri: null,
    capabilities: {},
    initializationOptions: { msfRc: { enableSolargraph: withSolargraph } },
  });
  conn.sendNotification('initialized', {});
  const initMs = performance.now() - t0;

  conn.sendNotification('textDocument/didOpen', {
    textDocument: { uri: URI, languageId: 'msf-resource', version: 1, text: DOC },
  });

  // Positions of interest in portscan.rc:
  //  - a command region does not really exist in portscan.rc (all-ruby), so we
  //    also exercise a synthetic command doc below. Here we hover/complete inside
  //    the ruby block (deferred to solargraph or empty when disabled) and at the
  //    top comment.
  const rubyPos = { line: 12, character: 4 };

  // Synthetic command-heavy doc to exercise the msfconsole endpoint.
  const CMD_URI = 'file:///bench/cmds.rc';
  const CMD_DOC = [
    'use auxiliary/scanner/portscan/tcp',
    'set RHOSTS 10.0.0.0/24',
    'setg THREADS 100',
    'frobnicate',
    'run -j',
    'back',
  ].join('\n');
  conn.sendNotification('textDocument/didOpen', {
    textDocument: { uri: CMD_URI, languageId: 'msf-resource', version: 1, text: CMD_DOC },
  });

  const completionSamples = [];
  const hoverSamples = [];
  const changeSamples = [];
  let errors = 0;
  let version = 1;

  for (let i = 0; i < ITER; i++) {
    // Completion of a datastore option ("set RH|").
    try {
      const a = performance.now();
      const items = await conn.sendRequest('textDocument/completion', {
        textDocument: { uri: CMD_URI },
        position: { line: 1, character: 6 },
      });
      completionSamples.push(performance.now() - a);
      const list = Array.isArray(items) ? items : items?.items || [];
      if (!list.find((it) => it.label === 'RHOSTS')) errors++;
    } catch {
      errors++;
    }

    // Hover on an unknown command verb ("frobnicate") -> null but must not throw.
    try {
      const a = performance.now();
      await conn.sendRequest('textDocument/hover', {
        textDocument: { uri: CMD_URI },
        position: { line: 0, character: 1 }, // over "use"
      });
      hoverSamples.push(performance.now() - a);
    } catch {
      errors++;
    }

    // Ruby-region completion (deferred). Should not throw whether or not
    // solargraph is available.
    try {
      await conn.sendRequest('textDocument/completion', {
        textDocument: { uri: URI },
        position: rubyPos,
      });
    } catch {
      errors++;
    }

    // didChange to force re-segmentation + diagnostics republish.
    version++;
    const a = performance.now();
    conn.sendNotification('textDocument/didChange', {
      textDocument: { uri: CMD_URI, version },
      contentChanges: [{ text: CMD_DOC + `\n# tick ${i}` }],
    });
    // Round-trip a lightweight request to observe when the change is processed.
    await conn.sendRequest('textDocument/hover', {
      textDocument: { uri: CMD_URI },
      position: { line: 2, character: 1 },
    });
    changeSamples.push(performance.now() - a);
  }

  const totalMs = performance.now() - t0;
  await conn.sendRequest('shutdown').catch(() => {});
  conn.sendNotification('exit');
  await new Promise((r) => setTimeout(r, 100));
  try {
    proc.kill();
  } catch {}

  const results = [
    summarize('completion(option)', completionSamples),
    summarize('hover(command)', hoverSamples),
    summarize('didChange+rtt', changeSamples),
  ];

  const opsTotal = completionSamples.length + hoverSamples.length + changeSamples.length + ITER;
  const throughput = Math.round((opsTotal / totalMs) * 1000);

  console.log('\n=== Metasploit RC LSP — endpoint benchmark ===');
  console.log(`iterations         : ${ITER}`);
  console.log(`solargraph bridge  : ${withSolargraph ? 'enabled' : 'disabled'}`);
  console.log(`init latency       : ${initMs.toFixed(2)} ms`);
  console.log(`total wall time    : ${totalMs.toFixed(1)} ms`);
  console.log(`requests handled   : ~${opsTotal}`);
  console.log(`throughput         : ~${throughput} req/s`);
  console.log(`diagnostics pushes : ${diagnosticsReceived}`);
  console.log('');
  console.log('latency (ms)        count    mean     p50     p95     p99     max');
  for (const r of results) {
    console.log(
      `${r.name.padEnd(18)} ${String(r.count).padStart(6)}  ${String(r.mean).padStart(6)}  ${String(r.p50).padStart(6)}  ${String(r.p95).padStart(6)}  ${String(r.p99).padStart(6)}  ${String(r.max).padStart(6)}`,
    );
  }

  // Stability assertions.
  const stable = !crashed && errors === 0 && diagnosticsReceived > 0;
  console.log('');
  console.log(`stability          : ${stable ? 'PASS' : 'FAIL'} (errors=${errors}, crashed=${crashed})`);
  if (stderr.trim()) console.log(`server stderr      :\n${stderr.trim().slice(0, 500)}`);
  process.exit(stable ? 0 : 1);
}

main().catch((e) => {
  console.error('bench failed:', e);
  process.exit(1);
});
