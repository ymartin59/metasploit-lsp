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
| `solargraphDiagnostics` | `rubocop` | Solargraph reporter: `rubocop`, `prism`, or `update_errors` |
| `enableMsfTypes` | `true` | Index the generated `Msf::Framework` type stub so `framework.` resolves |
| `msfTypesFile` | bundled `data/msf-framework-types.rb` | path to the MSF type stub |
| `solargraphPath` | `…/gem/ruby/3.3.0/bin/solargraph` | Solargraph binary (when `rubyBackend: solargraph`) |
| `rubyLspPath` | `…/gem/ruby/3.3.0/bin/ruby-lsp` | ruby-lsp binary (when `rubyBackend: ruby-lsp`) |
| `frameworkModulesDir` | `/opt/metasploit-framework/embedded/framework/modules` | module-path completion for `use`/`search` |
| `knowledgePath` | bundled `data/msf-knowledge.json` | command/option knowledge base |
| `enableRubyBackend` | `true` | set `false` for msfconsole-only mode (`enableSolargraph` kept as an alias) |

### Editor integration: opencode

[examples/opencode.json](examples/opencode.json) registers this server as a custom
LSP under opencode's `lsp` config key, using **solargraph with the `prism` reporter**
(clean syntax/lint diagnostics, no RuboCop style noise — see the comparison below)
plus the MSF type stub:

```json
{
  "lsp": {
    "metasploit-rc": {
      "disabled": false,
      "command": ["node", "$HOME/metasploit-lsp/src/server.js", "--stdio"],
      "extensions": ["rc"],
      "env": {},
      "initialization": {
        "msfRc": {
          "rubyBackend": "solargraph",
          "solargraphDiagnostics": "prism",
          "solargraphPath": "$HOME/.local/share/gem/ruby/3.3.0/bin/solargraph",
          "frameworkModulesDir": "/opt/metasploit-framework/embedded/framework/modules",
          "enableMsfTypes": true
        }
      }
    }
  }
}
```

Merge this `lsp.metasploit-rc` entry into your existing `~/.config/opencode/opencode.json`
(or a project-local `opencode.json`) alongside any other configured servers. Adjust
`command`'s path to wherever this repo is cloned, and drop `solargraphPath` /
`frameworkModulesDir` if your install matches the server's own defaults. Everything
under `initialization.msfRc` is opencode's pass-through of the LSP
`initializationOptions` — it's the same object documented in the settings table
above, wrapped exactly as [src/server.js](src/server.js) reads it.

> **Extension note:** `.rc` is used by several other tools; opencode's `extensions`
> match by suffix across the whole editor, so registering `"rc"` here means every
> `.rc` file opened in opencode routes to this server. If that's too broad for your
> setup, scope it to a project-local `opencode.json` instead of the global config.

**Plain `.rb` files should point directly at Solargraph, not at this server** — the
example above adds a second `lsp.ruby` entry for that. This server's segmenter
classifies every non-blank, non-comment line with no `<ruby>` region as a
**msfconsole command** (there's no fallback "it's just Ruby" mode); fed a normal
`.rb` file, every line falls into that bucket, so it would report a false "Unknown
msfconsole command" diagnostic on `def foo`, `end`, etc., and never defer to
Solargraph for completion since no line is ever classified as `ruby`:

```json
"ruby": {
  "disabled": false,
  "command": ["$HOME/.local/share/gem/ruby/3.3.0/bin/solargraph", "stdio"],
  "extensions": ["rb"],
  "env": {}
}
```

This is a bare Solargraph process — no virtual-doc bridging, no MSF shim, no
`initialization.msfRc`, since none of that applies outside `<ruby>` blocks in a
`.rc` file. Its diagnostics reporter comes from a `.solargraph.yml` in the project
being edited (defaults to `rubocop`), the same way Solargraph works standalone; to
reuse the `prism` reporter here too, copy
[stubs/solargraph_prism_reporter.rb](stubs/solargraph_prism_reporter.rb) into that
project and reference it from its own `.solargraph.yml`.

### Editor integration: VS Code

Unlike opencode, VS Code has no built-in setting for pointing at an arbitrary
stdio LSP — every server needs an extension to spawn and register it.
[examples/vscode](examples/vscode) is a minimal one: it launches
`src/server.js --stdio` and attaches it to `**/*.rc` files via a **pattern-based
document selector**, not a language contribution, so it never claims ownership
of the `.rc` extension the way installing a "real" extension would.

Run it from this repo:

```bash
cd examples/vscode
npm install          # pulls in vscode-languageclient
code --extensionDevelopmentPath="$PWD" "$HOME/path/to/your/rc-project"
```

That opens a second VS Code window with the extension loaded — open any `.rc`
file there and it's live. (Equivalently, open `examples/vscode` in VS Code and
press `F5` to launch an Extension Development Host.) To keep it running
persistently instead of via the dev host, package it with
[`vsce`](https://code.visualstudio.com/api/working-with-extensions/publishing-extension)
(`npx vsce package`) and install the resulting `.vsix` via **Extensions: Install
from VSIX…**.

Settings map onto the same `initializationOptions.msfRc` object documented
above, exposed as VS Code settings under the `metasploitRc.*` prefix — set them
in your `settings.json`:

```json
{
  "metasploitRc.serverPath": "/home/you/metasploit-lsp/src/server.js",
  "metasploitRc.rubyBackend": "solargraph",
  "metasploitRc.solargraphDiagnostics": "prism",
  "metasploitRc.solargraphPath": "/home/you/.local/share/gem/ruby/3.3.0/bin/solargraph",
  "metasploitRc.frameworkModulesDir": "/opt/metasploit-framework/embedded/framework/modules",
  "metasploitRc.enableMsfTypes": true
}
```

`metasploitRc.serverPath` defaults to the `src/server.js` two directories up
from `examples/vscode` (i.e. this repo's own server) — only set it if you've
copied the extension elsewhere. As with opencode, this extension doesn't touch
plain `.rb` files; point those at Solargraph directly (VS Code's official
[Solargraph extension](https://marketplace.visualstudio.com/items?itemName=castwide.solargraph)
covers that case) rather than at this server, for the same reason given above:
the segmenter has no "it's just Ruby" fallback.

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
| MSF member (`framework.`→`db`, via type stub) | ✅ | ❌ |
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

Diagnostics are a **more even trade-off** than completion. Solargraph's reporter is
selectable (`solargraphDiagnostics`), so it is compared in all three modes against
ruby-lsp (measured here):

| Scenario | sg/`rubocop` | sg/`prism` | sg/`update_errors` | ruby-lsp |
|---|:---:|:---:|:---:|:---:|
| Syntax error | ✅ | ✅ | ❌ | ✅ |
| Unused local variable | ✅ | ✅ | ❌ | ✅ |
| Style (quotes, spacing) | ✅ | ❌ | ❌ | ❌ |
| Clean code stays quiet | ✅ | ✅ | ✅ | ✅ |
| Style noise / false positives | high | none | none | none |
| Delivery | push | push | push | pull |

**Key result:** the custom **`prism`** reporter gives solargraph essentially the same
clean, high-signal diagnostics as ruby-lsp (both are Prism-based) — syntax errors +
basic warnings like unused variables, with clear messages and **no RuboCop style
noise** — while keeping solargraph's best-in-class completion. So you can have the
best of both in a single backend.

- **`rubocop`** (default) — full RuboCop lint **+ style**: most coverage but noisiest,
  and it emits false positives on the shim/virtual-doc scaffolding that the server
  filters out (diagnostics that don't map back to source are dropped).
- **`prism`** — our reporter ([stubs/solargraph_prism_reporter.rb](stubs/solargraph_prism_reporter.rb)):
  syntax + Prism warnings, lint-free, cheap. Recommended if RuboCop style is unwanted.
- **`update_errors`** — solargraph's internal syntax-only reporter; unreliable in
  practice (often reports nothing even on real syntax errors). Kept for completeness.
- **ruby-lsp** — Prism-based, pull delivery; adds RuboCop **style** only if the
  workspace bundle includes `rubocop` + a `.rubocop.yml`.

Net: **solargraph stays the default** (completion is the deciding factor); switch its
reporter to `prism` if you want lean, high-signal diagnostics instead of RuboCop
style enforcement.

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
- **MSF member types** (resolved): `framework.` resolves to the real
  `Msf::Framework` members (`db`, `datastore`, `sessions`, `modules`, `jobs`, …) via a
  generated type stub, and chains one level where a return type is documented (e.g.
  `framework.features.` → `Msf::FeatureManager`). See below.
- v1 uses a single shared Ruby scope for all blocks (specification §4.3); per-`binding`
  fidelity and ERB extraction are v2.

### MSF type stub (`framework.` completion)

Solargraph doesn't know the Metasploit API out of the box (it isn't an installed
gem, and the framework is ~2300 files — too many to index live). Instead,
[scripts/generate-msf-yard.rb](scripts/generate-msf-yard.rb) uses YARD to parse a
small **curated** set of framework files (`Msf::Framework` + key return-type
classes) and emits one compact stub, [data/msf-framework-types.rb](data/msf-framework-types.rb),
carrying method skeletons and `@return` tags. The solargraph backend drops that
single file into its workspace, so it is indexed cheaply and `framework.` resolves
to real members with one level of chaining.

```bash
npm run gen-msf-yard        # ruby scripts/generate-msf-yard.rb [FRAMEWORK_ROOT] [OUT]
```

The stub is committed so completion works out of the box; regenerate it to match a
different framework version. Only solargraph consumes it (ruby-lsp doesn't infer
through `@return` tags). Disable with `enableMsfTypes: false`.
