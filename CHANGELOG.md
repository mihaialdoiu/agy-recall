# Changelog

All notable changes to `agy-recall` are listed here.

## [0.1.0] - 2026-12-26

Initial standalone release of `agy-recall`, derived from `maxLWS/agy-memory` v0.4.2 (MIT).

### Added
- **In-Antigravity Memory Dashboard (MCP App)** served at `ui://agy-recall/dashboard.html` (`dist/dashboard.html`) with side-pane and global sidebar entrypoints:
  - Overview & Costs tab (KPIs, fixed token overhead breakdown, lazy savings, runtime backends).
  - Shared Memory tab (scope filtering, `1,536 B` inline-vs-index meter, create/edit/delete entries with revision checks).
  - Latency & Audit tab (7-day estimated token bar chart, per-operation p50/p95 table, recent 80-event log, Clear Log confirmation modal).
  - Archive & Search tab (live search playground with timing/token stats and per-project coverage).
- **Append-only telemetry** (`~/.gemini/agy-recall/telemetry.jsonl`, auto-rotated at 2 MiB, `0600` perms, opt-out via `AGY_RECALL_TELEMETRY=0`).
- **Dominant parent directory auto-labeling** for multi-folder projects and inline **Rename** overrides stored in `~/.gemini/agy-recall/scope-labels.json`.

### Changed
- Renamed plugin, hook group, resource URI, default data home (`~/.gemini/agy-recall`), and primary env vars (`AGY_RECALL_*`, with `AGY_MEMORY_*` fallbacks preserved).
- Configured `search_sessions`, `read_session`, and `memory_dashboard` with `"eager": false` to reduce fixed per-turn prompt overhead.
- Added `--no-warnings=ExperimentalWarning` to `node` args in `mcp_config.json` and `hooks.json` for clean stderr under Node 24.
