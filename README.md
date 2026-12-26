# agy-recall

Project Blackboard, Verbatim Session Archive, and In-Antigravity **Memory Dashboard** MCP plugin for Google Antigravity (App, CLI, and IDE).

100% local, zero runtime dependencies, zero network access.

## Features

- **Project & Global Blackboards (`board_read` / `board_post`)**: Store durable conventions, accepted architecture decisions, and open handoffs as atomic, revision-checked Markdown entries under `~/.gemini/agy-recall/boards/`.
- **Scoped `SessionStart` injection**: Injects active board entries inline up to `1,536 B` (~384 tokens), automatically collapsing to a key index when larger.
- **Verbatim Session Archive (`search_sessions` / `read_session`)**: Reads local Antigravity App, CLI, and IDE sessions strictly read-only with `ripgrep` pre-filtering and `32 MB / 2.5 s` scan budgets. Supports `text`, `file_history`, and `error_history` modes.
- **In-Antigravity Memory Dashboard (MCP App)**: Interactive UI rendered directly in the side pane (`+` -> **Memory Dashboard**) or left sidebar (**Memory Dashboard**), with zero background server:
  - **Overview & Costs** — KPIs, fixed baseline token overhead (`AGENTS.md` + eager schemas + lazy savings), and runtime backend status.
  - **Shared Memory** — Browse, filter, create, edit, and delete Global and per-project entries with inline-vs-index byte meters.
  - **Latency & Audit** — 7-day estimated token bar chart, p50/p95 latency per operation, recent 80-event audit log, and Clear Log control.
  - **Archive & Search** — Live search playground (reports exact `ms`, bytes, and est. tokens without polluting telemetry), per-project session coverage, dominant parent folder auto-labeling for multi-folder projects, and inline **Rename** overrides stored in `~/.gemini/agy-recall/scope-labels.json`.
- **Append-only Telemetry**: Logs `SessionStart` and core tool latency/token estimates to `~/.gemini/agy-recall/telemetry.jsonl` (`0600` perms, auto-rotated at 2 MiB; disable with `AGY_RECALL_TELEMETRY=0`).
- **Low Token Baseline**: Keeps `board_read` and `board_post` eager and marks `search_sessions`, `read_session`, and `memory_dashboard` lazy (`"eager": false`), saving ~950 tokens per turn on tool schemas.

## Requirements

- Node.js `>= 20` (Node `22.5+` / `24+` recommended for built-in `node:sqlite`)
- Optional: `ripgrep` (`rg`) for accelerated transcript pre-filtering

## Installation

From a local clone:

```sh
npm install
npm run build
./install.sh
./install.sh doctor
```

Or on Windows PowerShell:

```powershell
npm install
npm run build
.\install.ps1
.\install.ps1 doctor
```

### Configuration (Environment Variables)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `AGY_RECALL_HOME` | `~/.gemini/agy-recall` | Override storage root for boards, telemetry, and custom project labels. |
| `AGY_RECALL_DATA_DIR` | auto-discovered | Override Antigravity client data directory. |
| `AGY_RECALL_TELEMETRY` | enabled | Set to `0` to disable `telemetry.jsonl` recording. |
| `AGY_RECALL_SIBLING_HINT` | enabled | Set to `0` to omit the sibling-session hint on `SessionStart`. |
| `AGY_RECALL_SQLITE_TIMEOUT_MS` | `1000` | Read-only SQLite busy timeout (50–30000 ms). |
| `AGY_RECALL_DASHBOARD_HTML` | bundled `dist/dashboard.html` | Override dashboard HTML path for local UI iteration. |

*(Legacy `AGY_MEMORY_*` environment variable names remain supported as fallbacks.)*

## Development

```sh
npm run typecheck
npm run build
npm test
npm run validate
```

## License & Attribution

MIT License — see [LICENSE](./LICENSE).

`agy-recall` is a standalone derivative of [`maxLWS/agy-memory`](https://github.com/maxLWS/agy-memory) (Copyright (c) 2026 maxLWS), extended with the in-Antigravity Memory Dashboard MCP App, append-only latency/token telemetry, lazy MCP tool schema defaults, Node 24 warning suppression, and multi-folder project auto-labeling with custom display-name overrides.
