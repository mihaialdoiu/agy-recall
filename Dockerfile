# syntax=docker/dockerfile:1
# Minimal non-root image for MCP inspection (zero runtime dependencies).
FROM node:22-alpine

LABEL org.opencontainers.image.title="agy-recall MCP Server" \
      org.opencontainers.image.description="Project Blackboard, verbatim session archive, and Memory Dashboard MCP plugin for Google Antigravity." \
      org.opencontainers.image.source="https://github.com/mihaialdoiu/agy-recall" \
      org.opencontainers.image.licenses="MIT"

WORKDIR /app

COPY --chown=node:node package.json README.md LICENSE ./
COPY --chown=node:node dist/mcp-server.mjs ./dist/mcp-server.mjs
COPY --chown=node:node dist/dashboard.html ./dist/dashboard.html

ENV NODE_ENV=production

USER node

ENTRYPOINT ["node", "/app/dist/mcp-server.mjs"]
