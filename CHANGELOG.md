# Changelog

All notable changes to `blood-explorer` are documented in this file.

## v0.2.0 (2026-12-30)

### Added
- **Live workbench mode**: `--watch` and `--serve` (local HTTP + SSE on `127.0.0.1:4173`, preserving scenario and pan/zoom across edits and keeping the last good graph on build errors).
- **Diff mode and PR CI Action**: `blood-explorer diff <before> <after>` compares JSON bundles, package directories, or git refs (`--dir` or `<ref>:<subdir>`) for verdict regressions, new/fixed violations, and added or removed states and transitions. Supports terminal, Markdown, JSON, and `--html` diff overlay output, plus a reusable root `action.yml` that posts or updates a sticky PR comment.
- **Counterexample and path export**: `blood-explorer export <package-dir|bundle.json>` and viewer export buttons emit counterexample traces or manually stepped paths as JSON action sequences or starter replay test harnesses for TypeScript, Rust, and Go.
- **Interactive viewer upgrades**: manual outgoing transition stepping with path breadcrumbs, safe recursive-descent field-predicate filtering (no `eval`, `BigInt`-aware), action and invariant search, and offline SVG and Markdown export.
- **URL hash deep links**: `#scenario=<id>&node=<id>&step=<n>` restores and syncs viewer state in both exported HTML and live `--serve` mode.
- **Parser and model-checker fidelity**: recursive discovery and staging of nested `.blood` directories, multiple struct fields per line and block comments, reachable deadlock detection (`isDeadlock`, `deadlockStates`, `hasDeadlock`, and `--deadlock`), exact `u64`/`i64`/`u128`/`i128` precision via `BigInt` with safe decimal-string JSON serialization, and reconciled rendered vs explored edge counts (`renderedEdges <= totalEdges`).
- **Showcase gallery**: added `examples/checkout-idempotency`, `examples/lease-failover`, and `examples/game-round-loop`, each with a proved scenario and a violated mutant.
- **npm packaging**: zero-dependency compiled `dist/` bin entry via `scripts/build-dist.mjs` so `npx blood-explorer` runs directly from an installed package.

## v0.1.0 (2026-12-30)

- Initial public release: standalone CLI, versioned JSON schema (`schemaVersion: 1`), offline neon-grid HTML viewer, Pi Roam wrapper, `token-gate`, `lock-counter`, and `self-model` examples, and GitHub Actions CI on Blood `0.0.28`.
