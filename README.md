<div align="center">
  <img src="./assets/logo.svg" alt="agy-recall logo" width="64" height="64" />
  <h1>agy-recall</h1>
  <p>Persistent cross-project memory, session search, and an in-app observability dashboard for Google Antigravity (App, CLI, and IDE).</p>
  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D20-339933.svg" alt="Node >=20" />
    <img src="https://img.shields.io/badge/runtime%20deps-0-brightgreen.svg" alt="Zero runtime dependencies" />
    <img src="https://img.shields.io/badge/network-none%20(100%25%20local)-informational.svg" alt="100% local" />
  </p>
</div>

<p align="center">
  <img src="./assets/dashboard-preview.png" alt="agy-recall Memory Dashboard" width="900" />
</p>

## Highlights

- **Project & Global Blackboards** — Store durable rules, architectural decisions, and personal cross-project preferences as local Markdown entries. Active entries are injected at `SessionStart` with optional `ttlDays` expiry for temporary handoffs and a built-in secret-pattern guard.
- **Multi-Surface Session Archive** — Read-only recall across Antigravity **App**, **CLI**, and **IDE** conversations, artifacts, and Swarm boards. Search with exact `text`, Porter-stemmed FTS5 **`bm25`**, `file_history`, or `error_history` modes, accelerated by `ripgrep` and a persistent SQLite trace cache.
- **In-Antigravity Memory Dashboard** — Built-in MCP App rendered in the side pane or left sidebar with zero background servers:
  - **Overview & Costs** — Live auto-refresh (`5s`/`10s`/`30s`/`Off`), **Local Memory Hits & Token Savings** (measured raw vs. distilled tokens kept off the model and unobtrusive API value range), archive coverage, p50/p95 latency, fixed overhead breakdown, and backend status.
  - **Shared Memory** — Browse, filter, create, edit, delete, and prune expired entries with inline-cap meters.
  - **Playbooks** — Semi-automatic procedural memory mined locally from verified `failure → edits → exit-0 rerun` session patterns, with 1-click **Save as Playbook**, **Dismiss**, and **Dismiss All**.
  - **Latency & Audit** — 7-day token chart, per-operation latency table, and recent audit log.
  - **Archive & Search** — Live search playground, per-project coverage (with multi-folder auto-labeling and custom display-name overrides), and a zero-token **Session Inspector**.
- **Low Token Footprint & Private by Design** — Heavy tools load lazily (`"eager": false`), keeping fixed baseline overhead at ~634 tokens/turn. Runs 100% locally with zero runtime dependencies and zero outbound network calls.

## Installation

### Prerequisites

- Node.js `>= 20` (Node `22.5+` / `24+` recommended for built-in `node:sqlite`)
- Optional: `ripgrep` (`rg`) for faster transcript pre-filtering

### macOS / Linux

```sh
git clone https://github.com/mihaialdoiu/agy-recall.git
cd agy-recall
npm install && npm run build
./install.sh
```

### Windows (PowerShell)

```powershell
git clone https://github.com/mihaialdoiu/agy-recall.git
cd agy-recall
npm install; npm run build
.\install.ps1
```

## Verify It's Working

1. **Run diagnostics:**
   ```sh
   ./install.sh doctor
   ```
   Confirm every check reports `[OK]` (installed plugin, SQLite backend, `ripgrep`, MCP stdio smoke test with dashboard resource, `SessionStart` hook, and `agy plugin validate --strict`).
2. **Open the dashboard:**
   Click **`+`** in Antigravity's side pane and select **Memory Dashboard** (or open it from the left sidebar). You should see your indexed sessions across App/CLI/IDE and backend health pills.
3. **Test recall:**
   In **Archive & Search**, switch the mode to `bm25 (stemmed)` and run a query against a past topic. Results return with exact latency (`ms`) and estimated token size without polluting your telemetry log.

## License & Attribution

MIT License — see [LICENSE](./LICENSE).

`agy-recall` is a standalone fork of [`maxLWS/agy-memory`](https://github.com/maxLWS/agy-memory) (Copyright (c) 2026 maxLWS), extended with the in-Antigravity Memory Dashboard MCP App, live **Local Memory Hits & Token Savings** telemetry, semi-automatic **Playbooks** (procedural memory), FTS5 Porter BM25 search, persistent trace caching, ripgrep regex/deduplication, blackboard TTL expiry and secret guards, lazy MCP schema defaults, and multi-folder project auto-labeling with custom display names.
