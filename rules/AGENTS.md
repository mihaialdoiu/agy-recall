# agy-recall Rules

Use `agy-recall_memory` MCP tools (include `toolSummary`). Never grep or run sqlite3 over `~/.gemini/antigravity*`.

- **Read board**: Check `[agy-recall]` startup header (`id`, `scope`). If indexed, call `board_read(conversationId="<id>")` first. Board entries override older transcripts.
- **Update board**: Call `board_post(conversationId="<id>", key="<slug>", body="...")` for durable rules, decisions, or handoffs (`scope="global"` for cross-project prefs). Pass `expectedRevision` to update or delete. Never store secrets.
- **Verify history**: Pass `conversationId="<id>"` to `search_sessions` (`allScopes=true` only for other projects; use `mode="file_history"` or `mode="error_history"`). Never treat `INCOMPLETE SCAN` 0-matches as absence.
