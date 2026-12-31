# blood-explorer

[![CI](https://github.com/beardthelion/blood-explorer/actions/workflows/ci.yml/badge.svg)](https://github.com/beardthelion/blood-explorer/actions/workflows/ci.yml)

Standalone CLI and offline interactive state-graph viewer for [Blood](https://github.com/anomalyco/blood) `pkg/verify` models.

Blood's `pkg/verify` prints text traces and Mermaid statecharts, which works for small checks but gets hard to read once a model grows or breaks after several steps. `blood-explorer` runs `Spec.try_explore(...)` against a Blood package, emits versioned JSON with decoded readable state fields and per-step diffs, and renders an interactive three-pane viewer you can open directly in a browser with no server.

**[Try live demo](https://beardthelion.github.io/blood-explorer/)** in your browser, no install needed.

Individual demos: [token-gate](https://beardthelion.github.io/blood-explorer/token-gate.html) | [checkout-idempotency](https://beardthelion.github.io/blood-explorer/checkout-idempotency.html) | [lease-failover](https://beardthelion.github.io/blood-explorer/lease-failover.html) | [game-round-loop](https://beardthelion.github.io/blood-explorer/game-round-loop.html) | [lock-counter](https://beardthelion.github.io/blood-explorer/lock-counter.html) | [self-model](https://beardthelion.github.io/blood-explorer/self-model.html)

## Screenshots

Counterexample trace on the included `examples/token-gate` toy model (non-atomic invite token consume raced against admin revoke):

![Token gate violated counterexample](screenshots/token-gate-violated.png)

Same model with atomic consume proved across all reachable states:

![Token gate proved state graph](screenshots/token-gate-proved.png)

## Requirements

- [Blood](https://github.com/anomalyco/blood) (`0.0.22`, `0.0.27`, or `0.0.28`) on `PATH` (or pass `--blood /path/to/blood` / set `BLOOD_BIN`).
- Node.js `>= 22.18` (tested on Node 24) or Bun `>= 1.1`
- Zero runtime npm dependencies for `core/`, `cli/`, and `viewer/`

Note: the first run on a package fetches the `verify` dependency via `blood pkg update` and caches the resolved lockfile locally. Exploring a package compiles and executes that package's Blood code, so only run `blood-explorer` on packages you trust.

## 60-Second Quickstart

Run directly with `npx` (once published) or from a local clone:

```sh
# With npx:
npx blood-explorer ./path/to/blood-package --all --watch --serve

# From a local clone:
git clone https://github.com/beardthelion/blood-explorer.git
cd blood-explorer

# 1. List discovered models and scenarios
node cli/blood-explorer.ts examples/token-gate --list

# 2. Explore all scenarios and write a standalone offline HTML viewer
node cli/blood-explorer.ts examples/token-gate --all --html token-gate.html

# 3. Live workbench mode (rebuilds on save and pushes updates over SSE)
node cli/blood-explorer.ts examples/token-gate --all --watch --serve
```

## CLI Reference

### Explore a package

```sh
blood-explorer <package-dir> [options]
```

| Option | Description |
| --- | --- |
| `--scenario NAME`, `-s` | Explore one scenario by id (repeatable). Defaults to all discovered scenarios. |
| `--all` | Explore all discovered scenarios in the package. |
| `--list` | List discovered models and scenarios without compiling or running Blood. |
| `--out FILE`, `-o` | Write the versioned JSON bundle to `FILE`. |
| `--html FILE` | Write a self-contained offline HTML viewer (`connect-src 'none'`). |
| `--serve` | Serve the viewer on `http://127.0.0.1:4173` (use `--port 0` for a free port). |
| `--watch` | Watch `.blood` files (including nested directories) and `blood-explorer.json` and rebuild on save. |
| `--port N` | Port for `--serve` (default `4173`). |
| `--blood PATH` | Path to the `blood` binary (default: `BLOOD_BIN` env or `blood`). |
| `--max-states N` | Cap explored states per scenario. |
| `--max-depth N` | Cap BFS exploration depth per scenario. |
| `--max-nodes N` | Cap rendered graph nodes per scenario (default `64`, range `10..250`). |
| `--deadlock` | Treat reachable states with zero outgoing transitions as violations. |

Exit codes: `0` all scenarios PROVED, `1` any scenario VIOLATED/BOUNDED/UNKNOWN, `2` usage or build error.

### Diff two runs, directories, or git refs

```sh
blood-explorer diff <before> <after> [options]
```

Compares two JSON bundles, two Blood package directories, or two git refs (including `<ref>:<subdir>` or `--dir <subdir>`). Reports verdict regressions, new and fixed violations, and added or removed states and transitions. Exits `1` on regression and `0` otherwise.

```sh
# Compare two git refs in Markdown format
blood-explorer diff origin/main HEAD --dir examples/token-gate --format markdown

# Compare two JSON bundles and generate an offline viewer with a diff overlay
blood-explorer diff before.json after.json --html diff.html
```

### Reusable GitHub Action

Add `beardthelion/blood-explorer@main` (or a tagged release) to a pull request workflow to run `blood-explorer diff`, write to the job summary, and post or update a sticky PR comment:

```yaml
name: Blood Model Diff
on:
  pull_request:
permissions:
  contents: read
  pull-requests: write
jobs:
  model-diff:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0
      - uses: beardthelion/blood-explorer@main
        with:
          package-dir: examples/token-gate
          comment: "true"
          fail-on-regression: "true"
```

### Export counterexamples as replay tests

```sh
blood-explorer export <package-dir|bundle.json> [--scenario NAME] --format json|ts|rust|go [--out FILE]
```

Exports any counterexample trace as a JSON action sequence or a starter replay test harness for TypeScript (`node:test`), Rust (`#[test]`), or Go (`testing.T`).

## Interactive Viewer Features

- **Counterexample stepper**: Prev / Play / Next controls with per-step field diffs and `Trace Only` filtering.
- **Manual outgoing stepping**: click any state and step through its outgoing transitions in the right pane to build and export a custom path.
- **Safe field-predicate filter**: filter rendered states with expressions like `sessions_minted > 0 && token_revoked == true` using a built-in recursive-descent parser (no `eval`, `BigInt`-aware for 64-bit fields).
- **Action and invariant search**: search across scenario names, failure IDs, and transition action labels.
- **Offline exports**: download the current graph as standalone SVG, export a trace plus Mermaid diagram as Markdown, or export a counterexample or manual path as JSON / TS / Rust / Go replay code.
- **URL hash deep links**: `#scenario=<id>&node=<id>&step=<n>` links directly to a specific scenario, state, and trace step in both exported HTML and `--serve` mode.
- **Deadlock and diff badges**: reachable deadlock states are flagged in the scenario list, HUD stats, and graph; diff overlays highlight added states in green.

## Pi Roam Design Workbench

The optional plugin in `roam/` (plugin version 0.3.0) turns an explorer into a shared design workbench for a Pi Roam room. Everyone with the explorer open sees the same package, verdicts, graph, proposals, pins, and comparison, live, and the session's agents get tools on it.

- **Spec edit proposals**: an agent or editor proposes replacing a piece of text in one top-level `.blood` file. Proposing writes nothing. An editor applies or rejects it; applying re-checks that the text still occurs exactly once and marks the proposal `stale` if the file changed underneath. Paths outside the package are refused.
- **Re-run `pkg/verify`**: verify one scenario or every discovered scenario.
- **Pinned counterexample steps**: pin one step of a counterexample, with an optional note, for the room to see.
- **Side-by-side comparison**: run two scenarios and draw both graphs next to each other, with verdicts, counts, and the actions and fields found on only one side.

See [`roam/README.md`](roam/README.md) for the agent tools, roles, and install steps.

## Examples

- `examples/token-gate`: single-use invite token race condition vs atomic consume.
- `examples/lock-counter`: mutex-guarded counter vs unlocked mutant (with `blood-explorer.json` manifest).
- `examples/checkout-idempotency`: payment retry after network timeout with vs without idempotency keys.
- `examples/lease-failover`: distributed leader lease failover with vs without fencing tokens.
- `examples/game-round-loop`: stateful turn-based game round loop guarding against duplicate scoring.
- `examples/self-model`: dogfood Blood models checking `blood-explorer`'s own viewer session and staging pipeline invariants.

## Repository Layout

- `core/`: parser, driver generator, Blood runner, diff engine, and trace exporter.
- `cli/`: standalone CLI (`blood-explorer.ts`) and live `--watch` / `--serve` server (`server.ts`).
- `viewer/`: self-contained offline HTML viewer (`index.html`), HTML embedder (`embed.ts`), and React component (`ExplorerView.tsx`).
- `action.yml`: reusable composite GitHub Action for PR model diffs.
- `scripts/build-dist.mjs`: zero-dependency build script emitting compiled plain-JS `dist/` for npm / `npx`.
- `roam/`: optional Pi Roam plugin (`beardthelion.blood-explorer`) over `core/` and `viewer/ExplorerView.tsx`. It adds a shared design workbench: agents and editors propose edits to `.blood` files, re-run `pkg/verify`, pin counterexample steps, and compare two scenarios side by side. See `roam/README.md`.
- `examples/`: small self-contained Blood models (`token-gate`, `lock-counter`, `checkout-idempotency`, `lease-failover`, `game-round-loop`, and the dogfood `self-model`).
- `SCHEMA.md`: versioned JSON schema (`schemaVersion: 1`) and exact `BigInt` serialization rules.
- `CHANGELOG.md`: release notes.

## Supported Blood Versions and Known Limits

- **Tested with**: Blood `0.0.22`, `0.0.27`, and `0.0.28`. Blood is pre-alpha and `pkg/verify` APIs can change between releases.
- **Execution model**: running a model compiles and executes the target Blood package via `blood run`.
- **Struct decoding**: flat structs with booleans, integer primitives (including exact `BigInt` handling for `u64`/`i64`/`u128`/`i128`/`usize`/`isize`), strings, and fixed-size primitive arrays are decoded natively; nested structs or enums fall back to stringified field values.
- **`--list` version check**: `--list` does not compile or run models, but it invokes `blood --version` to report the detected compiler version.
- **Graph node cap**: rendered graphs default to at most 64 nodes (configurable up to 250 with `--max-nodes`). Initial states and the full counterexample trace are always included even when the explored space is much larger.
- **Parser heuristics**: automatic discovery expects standard `verify.spec(...)` calls in `test` blocks or wrapper functions. For parameterized or dynamically constructed models, use `blood-explorer.json`.

## Running Tests

```sh
npm test
npm run build
```

If `blood` is not on `PATH`, pass `BLOOD_BIN=/path/to/blood npm test`. The viewer tests require headless Chrome or Chromium (`CHROME_BIN` overrides the binary path).

## License

MIT. Copyright (c) 2026 beardthelion. See [LICENSE](LICENSE).
