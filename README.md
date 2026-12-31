# blood-explorer

Standalone CLI and offline interactive state-graph viewer for [Blood](https://github.com/anomalyco/blood) `pkg/verify` models.

Blood's `pkg/verify` prints text traces and Mermaid statecharts, which works for small checks but gets hard to read once a model grows or breaks after several steps. `blood-explorer` runs `Spec.try_explore(...)` against a Blood package, emits versioned JSON with decoded readable state fields and per-step diffs, and renders an interactive three-pane viewer you can open directly in a browser with no server.

**[Try live demo](https://beardthelion.github.io/blood-explorer/)** in your browser, no install needed.

Individual demos: [token-gate (race counterexample)](https://beardthelion.github.io/blood-explorer/token-gate.html) | [lock-counter (mutex mutant)](https://beardthelion.github.io/blood-explorer/lock-counter.html) | [self-model (blood-explorer checking itself)](https://beardthelion.github.io/blood-explorer/self-model.html)

## Screenshots

Counterexample trace on the included `examples/token-gate` toy model (non-atomic invite token consume raced against admin revoke):

![Token gate violated counterexample](screenshots/token-gate-violated.png)

Same model with atomic consume proved across all reachable states:

![Token gate proved state graph](screenshots/token-gate-proved.png)

## Requirements

- [Blood](https://github.com/anomalyco/blood) (`0.0.22`, `0.0.27`, or `0.0.28`) on `PATH` (or pass `--blood /path/to/blood` / set `BLOOD_BIN`). See the [Blood repository](https://github.com/anomalyco/blood) for installation instructions.
- Node.js `>= 22.18` (tested on Node 24) or Bun `>= 1.1`
- Zero runtime npm dependencies for `core/`, `cli/`, and `viewer/`

Note: the first run on a package fetches the `verify` dependency via `blood pkg update` and caches the resolved lockfile locally. Exploring a package compiles and executes that package's Blood code, so only run `blood-explorer` on packages you trust.

## 60-Second Quickstart

Clone the repository and run the CLI against the included `token-gate` example:

```sh
git clone https://github.com/beardthelion/blood-explorer.git
cd blood-explorer

# List discovered models and scenarios (exits 0)
node cli/blood-explorer.ts examples/token-gate --list

# Explore only the proved scenario (exits 0)
node cli/blood-explorer.ts examples/token-gate --scenario token_gate_atomic --html token-gate-proved.html

# Explore all scenarios, including the intentional race violation (exits 1 because token_gate_race is VIOLATED)
node cli/blood-explorer.ts examples/token-gate --all --out token-gate.json --html token-gate.html
```

Both `--all` example commands return exit code `1` on purpose because each example includes an intentional invariant violation so you can inspect a counterexample trace right away.

Open `token-gate.html` directly in any browser (`file://...`). You can also open `viewer/index.html` directly and drag-and-drop any JSON file emitted by `blood-explorer`.

With Bun, replace `node` with `bun`:

```sh
# Exits 1 because unlocked_mutant intentionally violates mutual exclusion
bun cli/blood-explorer.ts examples/lock-counter --all --html lock-counter.html
```

## Dogfooding (`examples/self-model`)

`examples/self-model` is a Blood `pkg/verify` model of `blood-explorer` itself. It covers two state machines from this repo:

- **Viewer and Roam session** (`viewer_session.blood`): bundle loading for an empty bundle or package A or B, `runAllVerdicts`, node and trace-step selection, and the Roam editor gate. Invariants: `no-stale-result`, `valid-selection`, `editor-only-run`.
- **Staging and graph extraction** (`staging_pipeline.blood`): temp staging dir lifecycle including staging and build errors, initial-state deduplication, and edge extraction around a violating terminal state. Invariants: `no-staging-leak`, `edges-within-explored`, `initial-flag-exact`.

Each machine has a proved scenario matching the current code, plus mutants that reintroduce bugs fixed during review.

```sh
# List the six self-model scenarios (exits 0)
node cli/blood-explorer.ts examples/self-model --list

# Explore all six (exits 1 because the four mutants are intentionally VIOLATED)
node cli/blood-explorer.ts examples/self-model --all --html self-model.html

# Check the Blood tests directly
cd examples/self-model && blood test
```

| Scenario | Verdict | Reproduces |
| --- | --- | --- |
| `viewer_session_fixed` | PROVED | Current viewer and Roam session behavior |
| `viewer_session_stale_mutant` | VIOLATED | Empty-bundle load or `runAllVerdicts` leaves the previous package's result on screen |
| `viewer_session_participant_mutant` | VIOLATED | A non-editor participant triggers a run |
| `staging_pipeline_fixed` | PROVED | Current staging cleanup and graph extraction |
| `staging_pipeline_leak_mutant` | VIOLATED | Staging error leaves the temp staging dir behind |
| `staging_pipeline_edges_mutant` | VIOLATED | Outgoing edges emitted from the violating state (`10/8 edges`) |

## Running on Your Own Package

1. Point `blood-explorer` at any directory containing `package.blood` and top-level `.blood` files with an `impl verify.Model<S, A> for M` (and optional `impl verify.Named<A> for M` for action labels):
   ```sh
   node cli/blood-explorer.ts /path/to/my-model --list
   ```
2. If your package defines scenarios in `test "..."` blocks (calling `verify.spec(...)` directly or via a helper function), they are discovered automatically. Otherwise, add a `blood-explorer.json` manifest next to `package.blood` (see below).
3. Run and open the generated offline HTML:
   ```sh
   node cli/blood-explorer.ts /path/to/my-model --all --html my-model.html
   ```

## CLI Reference

```text
blood-explorer <package-dir> [options]

Options:
  --scenario NAME   Explore one scenario by id (repeatable). Defaults to all
                    discovered scenarios if neither --scenario nor --all is set.
  --all             Explore all discovered scenarios in the package.
  --list            List discovered models and scenarios without running Blood.
  --out FILE        Write the JSON bundle to FILE (prints JSON to stdout when
                    neither --out nor --html is given).
  --html FILE       Write a standalone offline HTML viewer with embedded data.
  --serve           Serve the viewer at http://127.0.0.1 (default port 4173) and
                    keep running until SIGINT or SIGTERM.
  --watch           Re-explore when a top-level .blood file or blood-explorer.json
                    in <package-dir> changes (debounced about 150ms). Implies
                    --serve unless --out or --html is given. With --out or --html
                    and without --serve, rewrites those files on each change.
  --port N          Port for --serve (default 4173). 0 picks a free port.
  --blood PATH      Path to the blood binary (default: BLOOD_BIN env or "blood").
  --max-states N    Cap explored states per scenario (>= 1).
  --max-depth N     Cap BFS exploration depth per scenario (>= 1).
  --max-nodes N     Cap rendered graph nodes per scenario (default: 64, range 10..250).
  -h, --help        Show help.
```

### Exit Codes

- `0`: all explored scenarios are `PROVED` (or `--list` / `--help` succeeded).
- `1`: one or more scenarios are `VIOLATED`, `BOUNDED`, or `UNKNOWN`.
- `2`: usage error, missing package or scenario, invalid manifest, or Blood build failure.


## Live Workbench (`--watch --serve`)

`--serve` starts a local viewer on `127.0.0.1`. `--watch` re-runs exploration when a top-level `.blood` file or `blood-explorer.json` in the package directory changes. Together they keep the browser graph in sync while you edit a model:

```sh
node cli/blood-explorer.ts examples/token-gate --all --watch --serve
```

The command prints `Serving http://127.0.0.1:4173`. Open that URL. Pass `--port 0` to bind a free port; the printed URL includes the port that was chosen.

The server serves the viewer at `/`, the latest successful bundle at `/bundle.json`, and Server-Sent Events at `/events`. The served page is marked live and may connect back to the same origin. A saved standalone `--html` file stays offline: it keeps `connect-src 'none'` and does not open an event stream.

While the server is live, the top bar shows a status pill: `LIVE`, `REBUILDING` while Blood runs again, or `BUILD ERROR` with the compiler diagnostic if a save does not compile. A failed rebuild leaves the last successful graph on screen. Overlapping saves are coalesced so only one Blood build runs at a time, and a change that arrives during a build triggers one follow-up rebuild.

`--watch` without `--serve` starts the same server when neither `--out` nor `--html` is set. If `--out` or `--html` is set and `--serve` is not, the command rewrites those files after each successful rebuild and does not start a server. A failed rebuild leaves the previous files in place.

Stop the process with Ctrl-C or SIGTERM.

## Scenario Discovery and `blood-explorer.json`

`blood-explorer` never modifies your Blood package. It stages a temporary copy, ensures `verify` is in `deps` (promoting it from `test_deps` if needed), strips `test "..."` blocks from `*_tests.blood` while keeping helper functions, and runs a small generated Blood driver that calls `verify.spec(...).try_explore(...)`.

Scenarios are discovered in two ways:

1. **Automatic source parsing**:
   - Finds `impl verify.Model<S, A> for M` and optional `impl verify.Named<A> for M`.
   - Finds helper functions calling `verify.spec<M, S, A>(...)` invoked from `test "..."` blocks, as well as direct `verify.spec(...)` calls inside `test "..."` blocks.
2. **Optional `blood-explorer.json` manifest**:
   Place a `blood-explorer.json` next to `package.blood` to add or override scenarios explicitly (see `examples/lock-counter/blood-explorer.json` and `SCHEMA.md`):

```json
{
  "scenarios": [
    {
      "id": "unlocked_mutant",
      "label": "Lock check disabled (VIOLATED)",
      "specType": "CounterSpec",
      "modelExpr": "CounterSpec { enforce_lock: false }"
    }
  ]
}
```

If a Blood model fails to compile, `blood-explorer` exits with code `2` and prints the compiler diagnostics.

## Relation to `pkg/verify` Mermaid Output

Blood's built-in `pkg/verify` statechart renderer outputs static Mermaid diagrams and text witness traces. `blood-explorer` complements that output rather than replacing it:

- Decodes flat state structs into readable field maps instead of hex-encoded Mermaid node ids (tracked upstream in [anomalyco/blood#12432](https://github.com/anomalyco/blood/issues/12432)).
- Replays `Witness.Trace` step by step and highlights exact `before -> after` field diffs at each action.
- Gives you pan, zoom, keyboard navigation, and a `Trace Only` filter on larger state spaces without editing Mermaid by hand.

## Repository Layout

- `core/`: reusable TypeScript library (parser, driver generator, Blood runner, versioned schema v1 types). No UI or Roam dependency.
- `cli/`: zero-dependency CLI wrapper around `core/` and `viewer/embed.ts`.
- `viewer/`: self-contained offline `index.html`, `embed.ts` helper, and reusable React `ExplorerView.tsx`.
- `roam/`: optional Pi Roam plugin (`beardthelion.blood-explorer`) over `core/` and `viewer/ExplorerView.tsx`. It adds a shared design workbench: agents and editors propose edits to `.blood` files, re-run `pkg/verify`, pin counterexample steps, and compare two scenarios side by side. See `roam/README.md`.
- `examples/`: small self-contained Blood models (`token-gate`, `lock-counter`, and the dogfood `self-model`).
- `SCHEMA.md`: versioned JSON schema (`schemaVersion: 1`) and manifest specification.

## Supported Blood Versions and Known Limits

- **Tested with**: Blood `0.0.22`, `0.0.27`, and `0.0.28`. Blood is pre-alpha and package/verify APIs change between releases.
- **Execution model**: running a model compiles and executes the target Blood package via `blood run`.
- **Top-level `.blood` files only**: discovery and staging currently scan `.blood` files directly in the package root, not nested subdirectories.
- **Struct field parsing**: `parseStructFields` expects one struct field per line. Flat structs with booleans, integer primitives, strings, and fixed-size primitive arrays are decoded natively; nested structs or enums fall back to stringified field values.
- **Integer precision**: JSON numbers are parsed as JavaScript IEEE-754 `number` values, so `u64`/`i64` values above `2^53 - 1` lose precision in the viewer.
- **Deadlock checking**: the generated driver sets `deadlock: false` on `try_explore`.
- **`--list` version check**: `--list` does not compile or run models, but it invokes `blood --version` to report the detected compiler version.
- **Graph node cap**: rendered graphs default to at most 64 nodes (configurable up to 250 with `--max-nodes`). Initial states and the full counterexample trace are always included even when the explored space is much larger.
- **Parser heuristics**: automatic discovery expects standard `verify.spec(...)` calls in `test` blocks or wrapper functions. For parameterized or dynamically constructed models, use `blood-explorer.json`.

## Running Tests

```sh
npm test
```

If `blood` is not on `PATH`, pass `BLOOD_BIN=/path/to/blood npm test`. The viewer test requires headless Chrome or Chromium (`CHROME_BIN` overrides the binary path).

## License

MIT. Copyright (c) 2026 beardthelion. See [LICENSE](LICENSE).
