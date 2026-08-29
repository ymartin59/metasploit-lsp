# metasploit-lsp

Language server for Metasploit **resource scripts** (`.rc`). It gives IDEs and AI
agents syntax checking and completion for the hybrid `.rc` format — msfconsole
command lines plus embedded `<ruby> … </ruby>` blocks — by reusing
[Solargraph](https://solargraph.org) for the Ruby portions.

See [specification.md](specification.md) for the full design.

## How it works

The server is an **embedded language server**: it segments each `.rc` file into
regions and routes them (see [src/router.js](src/router.js)):

- `<ruby>` blocks → stitched into a **virtual Ruby document** (prefixed with a YARD
  type-seeding shim, [stubs/msf_rc_context.rb](stubs/msf_rc_context.rb)) and proxied
  to a `solargraph stdio` subprocess, with bidirectional position mapping
  ([src/virtualRuby.js](src/virtualRuby.js), [src/solargraphClient.js](src/solargraphClient.js)).
- msfconsole command lines → an in-process engine for command / module / datastore
  completion, hover, and unknown-command diagnostics
  ([src/msf/](src/msf/), knowledge base in [data/msf-knowledge.json](data/msf-knowledge.json)).
- Structural checks (unclosed `<ruby>`/ERB, orphan `</ruby>`) come from the segmenter
  ([src/segmenter.js](src/segmenter.js)).

If Solargraph can't start or crashes, the host degrades gracefully and keeps serving
msfconsole features.

## Install & run

```bash
npm install
npm start                 # launches the LSP server over stdio
```

Configure via LSP `initializationOptions.msfRc`:

| Setting | Default | Purpose |
|---------|---------|---------|
| `rubyBackend` | `solargraph` | Ruby backend for `<ruby>` blocks: `solargraph` or `ruby-lsp` |
| `solargraphPath` | `…/gem/ruby/3.3.0/bin/solargraph` | Solargraph binary (when `rubyBackend: solargraph`) |
| `rubyLspPath` | `…/gem/ruby/3.3.0/bin/ruby-lsp` | ruby-lsp binary (when `rubyBackend: ruby-lsp`) |
| `frameworkModulesDir` | `/opt/metasploit-framework/embedded/framework/modules` | module-path completion for `use`/`search` |
| `knowledgePath` | bundled `data/msf-knowledge.json` | command/option knowledge base |
| `enableRubyBackend` | `true` | set `false` for msfconsole-only mode (`enableSolargraph` kept as an alias) |

### Which Ruby backend?

Both are supported behind the same bridge; **solargraph is the default and recommended**
for resource scripts. Run the comparison yourself:

```bash
npm run compare-backends
```

Measured here (solargraph 0.60.3 vs ruby-lsp 0.26.11), completing the DSL that `.rc`
scripts actually use:

| Completion scenario | solargraph | ruby-lsp |
|---|:---:|:---:|
| Bareword DSL method (`print_st`→`print_status`, from shim) | ✅ | ❌ |
| Local-var member (`s = "abc"; s.up`) | ✅ | ❌ |
| Member after dot (`framework.`) | ✅ | ❌ |
| Literal receiver (`"abc".up`) | ✅ | ✅ |
| Constant (`Str`→`String`) | ✅ | ✅ |
| **Total** | **5/5** | **2/5** |

Resource scripts access the driver DSL via **barewords** (`framework`,
`print_status`) and **local variables**, exactly where solargraph's type inference
wins. ruby-lsp only completes statically-obvious receivers (literals/constants) but
ships bundled RuboCop diagnostics and is officially maintained — pick it if you want
those and can live with weaker completion.

#### Diagnostics comparison

```bash
npm run compare-diagnostics
```

Diagnostics are a **more even trade-off** than completion (measured here):

| Scenario | solargraph | ruby-lsp |
|---|:---:|:---:|
| Syntax error | ✅ | ✅ (clearer message) |
| Unused local variable | ✅ | ✅ |
| Style (quotes, spacing) | ✅ (RuboCop) | ❌ (no rubocop in its bundle) |
| Clean code stays quiet | ✅ | ✅ |
| Reports lint *and* syntax error together | ❌ (RuboCop halts on syntax error) | ✅ (Prism recovers) |
| Delivery | push | pull (`textDocument/diagnostic`) |

- **solargraph** runs full RuboCop out of the box: more coverage (lint **+ style**)
  but noisier, and it emits false positives on the shim/virtual-doc scaffolding that
  the server filters out (diagnostics that don't map back to source are dropped).
- **ruby-lsp** gives cleaner, higher-signal Prism diagnostics (syntax + basic lint)
  with no scaffolding noise and better syntax messages; it adds RuboCop **style** only
  if the workspace bundle includes `rubocop` + a `.rubocop.yml`.

Net: solargraph if you want RuboCop style enforcement; ruby-lsp for lean,
high-signal syntax/lint on short imperative `.rc` scripts. Completion remains the
deciding factor, so **solargraph stays the default**.

Ruby diagnostics from the chosen backend are published (as `source: solargraph` or
`source: ruby-lsp`) unioned with the host's structural + msfconsole diagnostics, with
ranges mapped back to the `.rc` source.

> **ruby-lsp setup note:** ruby-lsp normally manages a "composed bundle" and shells
> out to `bundle install` (needs network). The bridge bypasses this by synthesizing a
> minimal locked bundle in a private temp workspace and setting `BUNDLE_GEMFILE`, so it
> runs offline against already-installed gems. It requires `bundler` and the `ruby-lsp`
> gem to be installed.

Regenerate the knowledge base from an installed framework:

```bash
npm run gen-knowledge     # ruby scripts/generate-knowledge.rb [FRAMEWORK_ROOT]
```

## Tests

```bash
npm test                  # node --test
```

Tests cover the segmenter, source mapping, the msfconsole engine, and the Ruby
backend bridge for both solargraph and ruby-lsp (bridge tests auto-skip if a binary
is absent). They verify real completions (e.g. `print_st` → `print_status` via the
shim), source-mapped diagnostics with shim-noise filtering, and graceful degradation
when a binary is missing.

## Benchmark

```bash
npm run bench                       # host pipeline only, 2000 iterations
node bench/bench.js 3000            # custom iteration count
MSF_BENCH_SOLARGRAPH=1 node bench/bench.js 40   # include the Ruby bridge
```

The benchmark drives the **real server over JSON-RPC** and reports latency
percentiles, throughput, diagnostics pushes, and a stability verdict (every request
answered, no crash). Representative host-pipeline numbers on this machine:

```
throughput   : ~14000 req/s
completion    p50 0.035 ms   p95 0.17 ms   max 2.4 ms
hover         p50 0.034 ms   p95 0.16 ms
didChange+rtt p50 0.066 ms   p95 0.25 ms
stability     : PASS
```

## Notes / known limitations

- **Solargraph + incomplete buffers**: Solargraph returns *no* completions if the
  virtual document ends on an incomplete token (e.g. `framework.` mid-typing), which
  otherwise zeroes out completion for the whole file. The virtual-doc builder appends
  a sentinel statement to avoid this (validated in probing). Partial members
  (`framework.to_`) and mid-file dots already work.
- **Member type precision**: `framework.` currently completes to generic `Object`
  members because `Msf::*` types aren't in Solargraph's index. Generating the
  framework's YARD cache (specification §4.2, option 2) upgrades this to real
  `Msf::Framework` members. The DSL shim methods (`print_*`, `run_single`, …) already
  resolve.
- v1 uses a single shared Ruby scope for all blocks (specification §4.3); per-`binding`
  fidelity and ERB extraction are v2.
