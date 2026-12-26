# Contributing to `agy-recall`

Thanks for your interest in contributing to `agy-recall`!

## Local Setup

```sh
git clone https://github.com/mihaialdoiu/agy-recall.git
cd agy-recall
npm install
npm run typecheck
npm test
```

## Guidelines

- Keep runtime dependencies at zero — build-time dev dependencies (like `esbuild`, `typescript`, `@modelcontextprotocol/ext-apps`) are bundled into `dist/`.
- Never make outbound network requests from the MCP server, hook, or dashboard HTML.
- Keep Antigravity databases strictly read-only.
- Run `npm run typecheck`, `npm test`, and `node scripts/install.mjs doctor` before opening a pull request.
