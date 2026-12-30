# Blood Explorer (Pi Roam Plugin)

Thin Pi Roam plugin wrapper over `blood-explorer` (`blood-explorer/core` and `blood-explorer/viewer/ExplorerView`).

## Requirements

- Pi Roam `^1.12.0` (`@earendil-works/pi-roam`)
- Node.js `>= 26.15.1` for the Pi Roam plugin runtime (declared in `roam/package.json`; the standalone `blood-explorer` CLI and `core/` library run on Node.js `>= 22.18.0` or Bun `>= 1.1`)
- Blood `0.0.22`, `0.0.27`, or `0.0.28` on `PATH` (or set `BLOOD_BIN` in the environment where Pi Roam runs)
- Workspace `editor` role to scan or run Blood packages (exploring a package compiles and executes that package's Blood code on the host; `viewer` role is read-only)

## Install

Pi Roam's bundler requires imported packages to live inside the plugin's own `node_modules/` as real files (not symlinks pointing outside). Run the sync script from the repo root first:

```sh
node roam/sync-core.ts
pi-roam plugin install /path/to/blood-explorer/roam --yes
pi-roam plugin on beardthelion.blood-explorer
```

Set `BLOOD_BIN` in the environment where Pi Roam runs if `blood` is not on `PATH`.
