# Security & Privacy Policy

## Supported Versions

Security fixes are applied to the latest release and the `main` branch:

| Version | Supported |
| :--- | :---: |
| `main` / `0.1.x` | Yes |

## Privacy & Security Model

Because `agy-recall` indexes local Antigravity conversation histories, it is designed to be auditable, minimally privileged, and 100% local:

- **Zero runtime dependencies** — pre-built ESM bundles in `dist/mcp-server.mjs`, `dist/session-start.mjs`, and the self-contained CSP-safe `dist/dashboard.html` require no `node_modules` at runtime.
- **Zero network access** — `agy-recall` makes **no outbound HTTP/network requests**. All indexing, search, dashboard state, and board storage happen locally over MCP Stdio.
- **Strictly read-only on Antigravity state** — `conversation_summaries.db` is always opened in read-only mode (`node:sqlite` `{ readOnly: true }`, `sqlite3 -readonly`, or Python `file:...?mode=ro`), and `brain/*` transcripts, artifacts, and Swarm boards are never mutated.
- **Isolated local storage** — curated board entries, telemetry, and custom project labels are written atomically under `~/.gemini/agy-recall/` (mode `0700` dirs, `0600` files). Never store API keys, tokens, or credentials on a board.

## Reporting a Vulnerability

Please report suspected security vulnerabilities privately via GitHub Security Advisories:

- https://github.com/mihaialdoiu/agy-recall/security/advisories/new
