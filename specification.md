# Specification — LSP Server for Metasploit *Resource Scripts*

> **Goal**: provide syntax checking (diagnostics) and completion for Metasploit
> `.rc` files in IDEs (VS Code, Neovim, JetBrains…) and AI agents, **by reusing
> Solargraph** (an existing Ruby LSP) for all Ruby content.

- **Status**: proposal / implementation plan
- **Date**: 2026-08-29
- **Target environment**: Ruby 3.3, Solargraph 0.60.3, Node 24, Metasploit installed
  under `/opt/metasploit-framework`.
- **Solargraph binary**: `/home/yma/.local/share/gem/ruby/3.3.0/bin/solargraph`
  (invoked as `solargraph stdio`; path configurable via `msfRc.solargraphPath`).

---

## 1. Context & problem

### 1.1 What a *resource script* (`.rc`) is

A Metasploit resource script is a **hybrid format** interpreted by
`Rex::Ui::Text::Resource#load_resource`
(`lib/rex/ui/text/resource.rb`). Processing happens in this order:

1. **ERB first**: the whole file is passed through `ERB.new(...).result(binding)`.
   So `<%= %>` / `<% %>` directives are Ruby evaluated at load time.
2. **Line-by-line parsing** of the ERB result:
   - blank line → skipped;
   - line starting with `#` → **comment**, skipped;
   - line matching `<ruby>` (optional `binding='name'` attribute) → start of a
     **Ruby block**; everything up to `</ruby>` is concatenated then run via
     `eval(buff, binding)`;
   - **any other line** → **msfconsole command**, passed to `run_single(line)`.

Implications for the LSP:

| Region | Actual language | Intended LSP handling |
|--------|-----------------|-----------------------|
| `<ruby> … </ruby>` | Ruby (msfconsole driver context) | **delegated to Solargraph** |
| `<%= … %>` / `<% … %>` | Ruby (ERB) | delegated to Solargraph (phase 2) |
| lines outside blocks | msfconsole command DSL (`use`, `set`, `run`, `db_nmap`…) | **own engine** |
| `# …` | comment | ignored |

### 1.2 Ruby block execution context

`eval(buff, binding)` runs in the `binding` of `load_resource`, a method mixed into
the **console driver** (`Msf::Ui::Console::Driver`). So inside a `<ruby>` block,
`self` is the driver and the following are available:

- `framework` (the `Msf::Framework` instance, e.g. `framework.datastore['RHOSTS']`,
  `framework.db.hosts`, `framework.modules`…);
- `run_single("<console command>")` to execute an msfconsole command;
- print helpers: `print_status`, `print_line`, `print_error`, `print_good`,
  `print_warning`, `print_debug`;
- `active_module`, and the Rex/Msf API in general.

The `binding='name'` attribute lets **local variables be shared** across several
`<ruby>` blocks in the same file (named bindings are memoized in a `bindings[]`
table). The LSP must reconstruct this continuity (see §4.3).

> **Ruby backend is pluggable.** The bridge supports **Solargraph** (default) or
> **ruby-lsp**, selectable via `msfRc.rubyBackend`. A measured comparison on the
> resource-script DSL (see README / `npm run compare-backends`) found Solargraph
> resolves 5/5 target scenarios vs ruby-lsp 2/5: Solargraph infers bareword DSL
> methods and local-variable types (what `.rc` files use), while ruby-lsp only
> completes statically-obvious receivers (literals/constants) but adds bundled
> RuboCop diagnostics. Hence Solargraph is the default.
>
> **Solargraph diagnostics reporter is also selectable** via
> `msfRc.solargraphDiagnostics`: `rubocop` (default, full lint + style),
> `prism` (custom reporter — syntax + basic warnings, no style noise, ≈ ruby-lsp
> quality), or `update_errors` (internal, syntax-only, unreliable). The `prism`
> reporter (`stubs/solargraph_prism_reporter.rb`) is loaded into the Solargraph
> process via a generated `.solargraph.yml` `plugins:` entry and self-registers
> under the name `prism`. This lets a single backend combine Solargraph's superior
> completion with clean Prism-based diagnostics.

### 1.3 Why Solargraph alone is not enough

- Solargraph does not know the `.rc` extension and, even if mapped to Ruby, would
  **choke on the msfconsole command lines** (non-Ruby syntax) and on the
  `<ruby>`/`</ruby>` tags.
- The DSL context (`framework`, `run_single`, `print_status`…) is invisible to
  Solargraph without type seeding.
- Completion of **console commands**, **module paths**
  (`use auxiliary/scanner/...`) and **datastore options** is Metasploit-specific and
  out of Solargraph's scope.

---

## 2. Objectives

### 2.1 Functional (by priority)

1. **Syntax diagnostics**:
   - Ruby: parse/type errors reported by Solargraph inside blocks.
   - `.rc` structure: unclosed `<ruby>` tags, orphan `</ruby>`, invalid nesting,
     unclosed ERB.
   - msfconsole: unknown command (warning), clearly wrong arity.
2. **Completion**:
   - Ruby (inside `<ruby>`): delegated to Solargraph, **enriched with the driver DSL**.
   - msfconsole: command verbs, module paths, datastore option names.
3. **Hover**: Ruby documentation (Solargraph) + console command help.
4. **Go-to-definition / signature help**: delegated to Solargraph for Ruby.

### 2.2 Non-goals (v1)

- Actually running msfconsole or loading the framework at LSP runtime.
- Dynamic semantic completion depending on runtime state (sessions, jobs).
- Auto-formatting of the `.rc` file.

---

## 3. Architecture

### 3.1 Overview — "embedded language server" pattern

The server is an **LSP proxy / middleware** that segments the document into regions
and **re-routes** Ruby regions to a Solargraph instance driven as a subprocess
(`solargraph stdio`). This is the same pattern used for HTML→CSS/JS or
Vue/Svelte→tsserver.

```
        IDE / AI agent
             │  LSP (stdio/JSON-RPC)
             ▼
 ┌──────────────────────────────────────────────┐
 │        msf-rc-language-server (host)          │
 │                                               │
 │  ┌─────────────┐   ┌──────────────────────┐   │
 │  │  Segmenter  │   │  msfconsole engine   │   │
 │  │ (.rc → regions) │  (commands/modules/  │   │
 │  └─────┬───────┘   │   datastore)          │   │
 │        │           └──────────────────────┘   │
 │        ▼                                       │
 │  ┌──────────────────────┐                      │
 │  │ Virtual Ruby document │  (stitching +       │
 │  │  + position mapping   │   shim preamble)     │
 │  └─────────┬────────────┘                      │
 └────────────┼──────────────────────────────────┘
              │ LSP (stdio)
              ▼
        Solargraph (Ruby)
```

### 3.2 Host technology choice

**Recommendation: TypeScript / Node host** (`vscode-languageserver-node`).

- Mature LSP ecosystem, proven proxy/position-mapping tooling, direct VS Code packaging.
- Solargraph stays a **subprocess** (`solargraph stdio`), no hard dependency on a Ruby
  runtime on the host side.

*Alternative*: a Ruby host (embedding Solargraph as a library). Simpler for type
sharing but tight coupling and less direct IDE packaging.
→ Default decision: **TypeScript**, unless preference states otherwise.

### 3.3 Components

1. **Segmenter**: splits the text into typed regions `{kind, range, text}` with
   `kind ∈ {command, ruby, erb, comment, blank}`. Faithfully replicates the order of
   `load_resource` (ERB conceptually global — see §4.4).
2. **Virtual Ruby Document Builder**: concatenates Ruby blocks into a single virtual
   `.rb` document, prefixed with a **shim preamble** (§4.2), and maintains a
   bidirectional **position map** (source ↔ virtual).
3. **Solargraph client**: manages the subprocess lifecycle, opens/synchronizes the
   virtual document (`didOpen`/`didChange`), and proxies `completion`, `hover`,
   `definition`, `signatureHelp`, `diagnostics`.
4. **msfconsole engine**: knowledge base (commands, modules, options) + completion/
   diagnostics/hover providers for command lines.
5. **Request router**: based on the region under the cursor, dispatches to Solargraph
   (via remapping) or to the msfconsole engine.

---

## 4. Detailed design

### 4.1 Segmentation

A state machine reproducing `load_resource`:

- State `TOP`: classifies each line (`#`, blank, `<ruby…>`, else command).
- `<ruby>` detection: regex `/<ruby(\s+binding=(?:'(\w+)'|"(\w+)"))?\s*>/i`
  → switches to state `RUBY`, records the `binding` attribute.
- State `RUBY`: accumulates until `</ruby>`. If EOF is reached → diagnostic
  "unclosed `<ruby>` block".
- The `<ruby>`/`</ruby>` delimiters are **excluded** from the Ruby text but their
  positions are kept for mapping.

> ⚠️ Fidelity to the MSF parser: the test is `line =~ /<ruby/` on a *stripped* line.
> We document this looseness (e.g. `<ruby>` at end of line) and emit a **hint** if
> text follows the tag on the same line, since MSF ignores it.

### 4.2 Shim preamble (type seeding for Solargraph)

So Solargraph offers useful completion inside blocks, the virtual document is
prefixed with a **Ruby shim** describing the driver context. Two options, combinable:

1. **Static versioned shim** (`stubs/msf_rc_context.rb`): a YARD-annotated file
   declaring the context methods/variables:

   ```ruby
   # @return [Msf::Framework]
   def framework; end
   # @param cmd [String] @return [void]
   def run_single(cmd); end
   def print_status(msg); end
   def print_line(msg); end
   def print_error(msg); end
   def print_good(msg); end
   def print_warning(msg); end
   def print_debug(msg); end
   # @return [Msf::Module, nil]
   def active_module; end
   ```

2. **Gem-based seeding**: generate/point to the YARD cache of
   `metasploit-framework` so `framework.db.hosts`, `framework.datastore[...]`, etc.
   are typed. Optional (expensive) step, documented as a "precision improvement".

The shim is **inserted at the top** of the virtual document; its lines are marked
`generated` and **excluded from remapping** (no source position maps to them, so its
diagnostics are filtered out).

### 4.3 Virtual Ruby document & `binding` continuity

- All Ruby blocks of a file are concatenated in order of appearance, separated by a
  neutral marker (`\n# --- block N ---\n`) preserving relative line numbers.
- **Variable continuity**: in MSF, blocks sharing `binding='x'` share their locals;
  blocks with no attribute each get a fresh `binding`.
  - v1 (pragmatic): concatenate **all** blocks into a single virtual scope. This
    **over-approximates** scope (variables visible beyond their real reach) but avoids
    false "unknown variable" positives between blocks — acceptable for completion/
    diagnostics.
  - v2 (faithful): group by `binding` name into distinct virtual documents (one per
    group + one per anonymous block), each synchronized separately.
- Each Ruby region keeps an **offset delta** (source line/column → virtual
  line/column) to translate positions in both directions.

### 4.4 ERB (phase 2)

`load_resource` evaluates ERB **globally before** segmentation. In v1, ERB is treated
as an opaque region: we **do not** analyze its content (no false diagnostics), but we
flag unclosed ERB tags. In v2, extract the Ruby from `<% %>`/`<%= %>` into the virtual
document with an appropriate ERB preamble.

### 4.5 Position mapping

`SourceMap` structure: an ordered list of segments
`{ sourceRange, virtualRange, kind }`. Two operations:

- `toVirtual(sourcePos) → virtualPos | null` (null if outside a Ruby region).
- `toSource(virtualPos) → sourcePos | null` (null if inside the shim/preamble).

Rebuilt on each `didChange` (debounced). The `Range`, `Location`, and diagnostic
bounds returned by Solargraph are translated back via `toSource`.

### 4.6 msfconsole engine

**Knowledge base** (generated offline, cached as JSON):

- **Console commands**: extracted from the dispatchers
  (`lib/msf/ui/console/command_dispatcher/*.rb`: `core`, `modules`, `db`, `jobs`,
  `sessions`, `exploit`, `auxiliary`, `post`, `payload`, …). E.g. core: `use`,
  `set`, `setg`, `unset`, `run`, `exploit`, `back`, `sessions`, `jobs`, `db_nmap`,
  `search`, `connect`, `route`, `load`, `save`, `spool`, `sleep`, `resource`…
  Each command: `{name, dispatcher, help, usage}` (via `cmd_*_help`).
- **Modules**: path tree under
  `.../framework/modules/{exploits,auxiliary,post,payloads,encoders,nops,evasion}`
  to complete `use <path>` and `search`.
- **Datastore options**: list of common options (`RHOSTS`, `RPORT`, `LHOST`,
  `LPORT`, `THREADS`, `VERBOSE`, `PAYLOAD`, `SESSION`…) to complete `set <OPT>` /
  `setg <OPT>`. Higher precision possible if a module is "active" via an earlier
  `use` in the file (light flow analysis, v2).

**Base generation**: a Ruby script run with the MSF environment
(`msfconsole -x "..."` or direct framework loading) producing
`data/msf-knowledge.json`. Versioned + regenerable; **not** required at LSP runtime.

**Providers**:

- *Completion*: first token of the line → verbs; after `use`/`search` → modules;
  after `set`/`setg`/`unset` → options.
- *Diagnostics*: unknown verb → `Warning`; non-existent `use <path>` → `Warning`;
  empty command line → nothing.
- *Hover*: command help.

### 4.7 LSP request routing

For `completion`/`hover`/`definition`/`signatureHelp`:

```
pos = params.position
region = segmenter.regionAt(pos)
switch region.kind:
  ruby → solargraph(map.toVirtual(pos)) then remap results via toSource
       + merge DSL items from the shim
  command → msfconsole engine
  comment/blank → no suggestions
  erb → (v1) none; (v2) solargraph
```

Diagnostics: **union** of Solargraph diagnostics (translated back, shim excluded) and
msfconsole + structural diagnostics. Published via `textDocument/publishDiagnostics`.

---

## 5. Lifecycle & synchronization

1. `initialize`: advertise capabilities
   (`completionProvider` with `triggerCharacters` `[" ", "/", "="]`,
   `hoverProvider`, `definitionProvider`, `documentSync = incremental`,
   `diagnosticProvider`). Start the `solargraph stdio` subprocess and handshake.
2. `didOpen`: segmentation → build the virtual document → `didOpen` toward Solargraph.
3. `didChange` (incremental, debounced ~150 ms): re-segmentation, virtual + SourceMap
   update, relayed `didChange`, recompute msfconsole diagnostics.
4. `didClose` / `shutdown`: clean shutdown of the virtual document and the subprocess.

Robustness: if Solargraph crashes → automatic restart (backoff); msfconsole features
stay available (graceful degradation).

---

## 6. Proposed project layout

```
metasploit-lsp/
├── specification.md
├── package.json                # TypeScript host
├── src/
│   ├── server.ts               # LSP bootstrap (vscode-languageserver)
│   ├── segmenter.ts            # split .rc → regions
│   ├── sourceMap.ts            # source ↔ virtual position mapping
│   ├── virtualRuby.ts          # build the virtual Ruby doc + shim
│   ├── solargraphClient.ts     # subprocess + LSP proxy
│   ├── msf/
│   │   ├── knowledge.ts        # load data/msf-knowledge.json
│   │   ├── completion.ts
│   │   ├── diagnostics.ts
│   │   └── hover.ts
│   └── router.ts               # dispatch by region
├── stubs/
│   └── msf_rc_context.rb       # YARD shim of the driver context
├── data/
│   └── msf-knowledge.json      # generated base (commands/modules/options)
├── scripts/
│   └── generate-knowledge.rb   # extraction from metasploit-framework
├── syntaxes/                   # (optional) TextMate .rc grammar for highlighting
├── clients/
│   └── vscode/                 # VS Code extension (activate on .rc)
└── test/
    ├── fixtures/*.rc           # e.g. portscan.rc, basic_discovery.rc
    └── *.test.ts
```

---

## 7. File association

`.rc` is ambiguous (also used by other tools). Strategy:

- A `msf-resource` language declared on the client side for the `.rc` extension.
- Recognition heuristic (for unconfigured agents/IDEs): presence of
  `<ruby>`/`</ruby>`, or lines starting with msfconsole verbs (`use `, `set `,
  `run`, `db_nmap`), or a `scripts/resource/` path.
- Configuration: `msfRc.enable` + `msfRc.solargraphPath`
  (default `/home/yma/.local/share/gem/ruby/3.3.0/bin/solargraph`) +
  `msfRc.frameworkPath` (default `/opt/metasploit-framework/...`).

---

## 8. Delivery plan (milestones)

| Milestone | Content | Exit criterion |
|-----------|---------|----------------|
| **M0 — Skeleton** | stdio LSP server, `initialize`, `.rc` association, empty diagnostics echo | IDE connects, no crash |
| **M1 — Segmenter + structural** | region splitting, unclosed `<ruby>`/ERB diagnostics, TextMate highlighting | unclosed tags flagged on fixtures |
| **M2 — Solargraph bridge** | virtual doc + shim + SourceMap, proxy Ruby completion/hover/diagnostics | `framework.`/`print_` completion inside a `<ruby>` block; Ruby errors located correctly |
| **M3 — msfconsole engine** | generated knowledge base, command/module/option completion, unknown-verb diagnostics | `use `, `set ` complete; unknown command → warning |
| **M4 — Integration & robustness** | unified routing, diagnostics union, Solargraph restart, settings | full demo on `portscan.rc` / `basic_discovery.rc` |
| **M5 (optional)** | `binding` fidelity (§4.3 v2), ERB (§4.4 v2), module-active datastore | option completion driven by the current `use` |

---

## 9. Testing & validation

- **Unit**: segmenter (edge cases: malformed `<ruby>`, orphan `</ruby>`, tag at end
  of line, multiple blocks, `binding='x'`), SourceMap (position round-trip),
  knowledge-base parser.
- **LSP integration**: completion/hover/diagnostics scenarios via a client harness on
  real fixtures (`scripts/resource/*.rc` from the installed framework).
- **MSF-parser fidelity**: compare LSP segmentation to the real behavior of
  `load_resource` on a corpus (block delimiters must match).
- **Solargraph non-regression**: translated-back positions/diagnostics must point to
  the correct source offsets (dedicated mapping tests).

## 10. Risks & mitigations

| Risk | Impact | Mitigation |
|------|--------|-----------|
| Ruby↔source position drift | mislocated diagnostics/hover | round-trip-tested SourceMap, fixed-width block markers |
| Poor MSF typing in Solargraph | Ruby completion limited to shim | rich YARD shim (§4.2) + optional `metasploit-framework` YARD cache |
| Over-approximated `binding` scope (v1) | rare scope false positives/negatives | documented; faithful v2 by binding groups |
| Knowledge base stale vs MSF version | missing commands/modules | versioned regeneration script, configurable `frameworkPath` |
| ERB interleaved with the rest | Ruby not analyzed in v1 | opaque region in v1, extraction in v2 |
| Solargraph subprocess dependency | loss of Ruby features on crash | backoff restart + graceful degradation (msfconsole stays active) |

---

## 11. Open decisions (to settle)

1. **Host language**: TypeScript (recommended) vs Ruby embedding Solargraph.
2. **MSF type seeding** (resolved): static shim (DSL methods) **plus** a
   YARD-generated type stub for `Msf::Framework` and key return types
   (`scripts/generate-msf-yard.rb` → `data/msf-framework-types.rb`), indexed by
   Solargraph. Bounded (curated file set, one emitted file) rather than indexing the
   full ~2300-file framework. `framework.` resolves to real members with one level of
   chaining. Toggle via `enableMsfTypes`.
3. **v1 `binding` scope**: single scope (simple) accepted by default.
4. **Priority target clients**: VS Code first, then generic config (Neovim/…) via the
   standard LSP binary.
