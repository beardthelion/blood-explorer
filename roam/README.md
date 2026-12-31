# Blood Explorer

Pi Roam plugin for `blood-explorer`: a shared design workbench for Blood `pkg/verify` models, built over `blood-explorer/core` and `blood-explorer/viewer/ExplorerView`.

Everyone who has an explorer open sees the same package, verdicts, graph, proposals, pins, and comparison, live. The session's agents get tools on the explorer, so a room can work on a spec together.

## What the workbench adds

- **Spec edit proposals.** An agent or an editor proposes replacing a piece of text in one top-level `.blood` file of the package. `oldText` must occur exactly once. Proposing writes nothing. An editor applies or rejects a pending proposal from the view, or an agent applies it with a tool. Applying re-checks that `oldText` still occurs exactly once; if the file changed underneath, nothing is written and the proposal is marked `stale`. Only a top-level `.blood` file of the scanned package can be named: paths, separators, symlinks, and anything resolving outside the package are refused.
- **Re-run `pkg/verify`.** `verify` runs one scenario, or every discovered scenario, and stores the verdicts and the graph as before.
- **Pinned counterexample steps.** A pin records one step of a scenario's counterexample: its action, state label, fields, and field changes, plus an optional note. Pins stay on the explorer for the room. An agent's `pin-step` call also shows as its own row in the session transcript, naming the scenario and step, with the note under it.
- **Side-by-side comparison.** `compare` runs two scenarios, each from the explorer's package or from another package directory, and draws both graphs next to each other on the explorer view, with verdicts, state and edge counts, trace lengths, and the actions and state fields found on only one side. Pinned states are outlined in the comparison graphs.

## Agent tools

Tools are on the kind `beardthelion.blood-explorer.explorer`, behind Pi Roam's code mode. A dash in a verb reads as `_` in the installed name.

| Tool | Installed name | Needs |
| --- | --- | --- |
| `make` | `beardthelion__blood_explorer__explorer__make` | Editor at the place |
| `sources` | `...__sources` | Editor on the explorer |
| `propose-edit` | `...__propose_edit` | Editor |
| `proposals` | `...__proposals` | Read |
| `apply-proposal` | `...__apply_proposal` | Editor |
| `reject-proposal` | `...__reject_proposal` | Editor |
| `verify` | `...__verify` | Editor |
| `pin-step` | `...__pin_step` | Editor |
| `pins` | `...__pins` | Read |
| `unpin-step` | `...__unpin_step` | Editor |
| `compare` | `...__compare` | Editor |

`explorer` comes from `pi__things__workspace__things` or from `make`.

## Roles

Scanning, running, reading sources, proposing, applying, pinning, and comparing all sit on the `write` tick, which needs the Editor role, as before. Exploring a package compiles and runs that package's Blood code on the host, and the source tools read and write host files. A Viewer or Participant can read the stored proposals, pins, and comparison, and cannot run or change anything. A session's agents are Editor of their own session, so an explorer made in the session is theirs to work on; on an explorer from a place above, their role there decides.

The explorer kind is version 2. It adds the `sourcesJson`, `proposalsJson`, `pinsJson`, and `compareJson` state and the workbench methods. Version 1 members are unchanged.

## Requirements

- Pi Roam `^1.12.0` (`@earendil-works/pi-roam`)
- Node.js `>= 26.15.1` for the Pi Roam plugin runtime (declared in `roam/package.json`; the standalone `blood-explorer` CLI and `core/` library run on Node.js `>= 22.18.0` or Bun `>= 1.1`)
- Blood `0.0.22`, `0.0.27`, or `0.0.28` on `PATH` (or set `BLOOD_BIN` in the environment where Pi Roam runs)
- Workspace `editor` role to scan or run Blood packages

## Install

Pi Roam's bundler requires imported packages to live inside the plugin's own `node_modules/` as real files (not symlinks pointing outside). Run the sync script from the repo root first:

```sh
node roam/sync-core.ts
pi-roam plugin install /path/to/blood-explorer/roam --yes
pi-roam plugin on beardthelion.blood-explorer
```

Set `BLOOD_BIN` in the environment where Pi Roam runs if `blood` is not on `PATH`.

## Tests

From `roam/`, after `npm install --ignore-scripts` and `node sync-core.ts`:

```sh
npm test
```

`test/workbench.test.ts` covers the proposal, pin, path, and diff logic. `test/server.test.ts` runs the kind on Pi Roam's `kindServer` and checks the Editor gate for Viewer and Participant. `test/harness.test.ts` runs the agent tools through a session worker on the faux model.

Pi Roam 1.12.0's test harness resolves `@earendil-works/pi-roam/v1/worker/harness` from the plugin's own `node_modules`, and its plugin build refuses a published API contract file that sits under the plugin's `node_modules`. A running Pi resolves that contract from its own install instead, so the plugin loads there. To run the harness tests, point `roam/node_modules/@earendil-works/pi-roam` at a Pi Roam install outside the plugin folder.
