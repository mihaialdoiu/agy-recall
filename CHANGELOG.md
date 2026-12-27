# Changelog

All notable changes to `agy-recall` are listed here.

## [0.2.0] - 2026-12-27

### Added
- **Semi-automatic procedural memory (Playbooks):**
  - New **Playbooks** tab in the Memory Dashboard with live candidate count badge (`Playbooks (N)`).
  - Local candidate miner (`src/playbooks.ts`, zero extra LLM/API cost) scans recent non-child sessions via `trace-cache.db` for verified **failure → file edits → exit-0 passing rerun** sequences, normalizes error signatures, and clusters recurring fixes with `occurrences` counts.
  - 1-click **Save as Playbook** (opens the entry modal pre-filled with scope, slug key, title, and verified fix markdown, protected by the secret-pattern guard), individual **Dismiss**, and **Dismiss All** (`~/.gemini/agy-recall/dismissed-playbooks.json`, atomic `0600` writes).
  - Zero-token app-only tool `dashboard_dismiss_playbook` (`visibility: ["app"]`; supports single `candidateId` and batch `candidateIds`).
- **Local Memory Hits & Token Savings:**
  - Measures on-disk `rawBytes` for matched transcripts in `search_sessions` (all 4 modes) and `read_session`, and tracks `savedEstTokens` (`raw - returned` for archive hits, conservative `2,000` est. tokens for active blackboard hits).
  - Updated **Overview & Costs** KPI card to **Local Memory Hits** and added the **Local Memory Hits & Token Savings** breakdown showing matched local transcripts vs. distilled output sent to the model, `% filtered locally`, and an unobtrusive `Est. API value` footer line.
- **Live auto-refresh** header control (`5s`, `10s` default, `30s`, `Off`) persisted in `localStorage`, using silent polling that pauses when hidden, busy, a modal is open, or an input/textarea/select inside a panel is focused.

### Changed
- Optimized GitHub Actions CI so PRs run fast `ubuntu-latest` (Node 22/24) checks while `macos-latest (Node 24)` runs post-merge on `main` and manual `workflow_dispatch`.
- Updated `devDependencies` (`esbuild` `0.28.2`, `typescript` `7.1.2`, `@types/node` `26.6.12`) and rebuilt `dist/dashboard.html`.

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
