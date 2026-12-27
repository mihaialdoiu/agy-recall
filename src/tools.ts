import { performance } from "node:perf_hooks";
import { boardPostResult, boardReadResult, pruneExpiredBoardEntries } from "./board.js";
import { collectDashboardState, DASHBOARD_RESOURCE_URI, saveScopeLabel } from "./dashboard.js";
import { dismissPlaybookCandidates, minePlaybookCandidates } from "./playbooks.js";
import { formatScopeKey, parseExplicitScopeKey } from "./scope.js";
import { searchSessionsResult } from "./search.js";
import { loadMultiClientCatalog, readSessionResult, resolveConversationContext } from "./store.js";
import { BLACKBOARD_HIT_SAVED_TOKENS, clearTelemetryEvents, estimateTokens, recordTelemetryEvent } from "./telemetry.js";
import type { BoardSourceRef, ScopeKey, ToolResult } from "./types.js";

export interface McpToolAnnotations {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  _meta?: Record<string, unknown>;
}

const READ_ONLY_LOCAL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const APP_ONLY_META = {
  ui: { visibility: ["app"] },
} as const;

const DASHBOARD_PANE_META = {
  ui: { resourceUri: DASHBOARD_RESOURCE_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Memory Dashboard", hideFloatingComposer: true },
      { type: "global", title: "Memory Dashboard" },
    ],
  },
} as const;

export const TOOL_DEFINITIONS: McpToolDefinition[] = [
  {
    name: "board_read",
    description:
      "Read active Project Blackboard entries (decisions, conventions, handoffs) with revisions, source sessions, and paths. Local read-only.",
    annotations: { title: "Read Project Blackboard", ...READ_ONLY_LOCAL },
    inputSchema: {
      type: "object",
      properties: {
        conversationId: { type: "string", description: "Current session UUID from [agy-recall] header." },
        scope: { type: "string", default: "all", description: "'all' (project+global), 'project', 'global', or explicit scope key." },
        keys: { type: "array", items: { type: "string" }, description: "Optional entry keys to fetch." },
        query: { type: "string", description: "Optional AND filter." },
        includeExpired: { type: "boolean", default: false, description: "Include expired handoff entries." },
        offset: { type: "integer", minimum: 0, description: "Entry paging offset." },
        maxChars: { type: "integer", minimum: 200, maximum: 8200, description: "Char cap (default 8200)." },
      },
    },
  },
  {
    name: "board_post",
    description:
      "Create, replace, or delete one keyed Project Blackboard entry (entries/<key>.md). Updates and deletes require expectedRevision.",
    annotations: {
      title: "Update Project Blackboard",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", minLength: 1, description: "Lowercase slug key (1..64 of a-z, 0-9, '.', '_', '-')." },
        body: { type: "string", description: "Markdown body (required unless delete=true)." },
        title: { type: "string", description: "Optional short title." },
        conversationId: { type: "string", description: "Current session UUID from [agy-recall] header." },
        step: { type: "integer", minimum: 0, description: "Optional source step." },
        scope: { type: "string", default: "project", description: "'project' (default), 'global', or explicit scope key." },
        ttlDays: { type: "number", minimum: 0, maximum: 3650, description: "Optional TTL in days for temporary handoffs (0 clears TTL)." },
        expectedRevision: { type: "string", description: "12-char revision hash for updates/deletes." },
        delete: { type: "boolean", default: false, description: "Set true with expectedRevision to remove entry." },
      },
      required: ["key"],
    },
  },
  {
    name: "search_sessions",
    description:
      "List or search local Antigravity sessions (App/CLI/IDE). Omit query to list. Modes: 'text' (exact AND), 'bm25' (Porter-stemmed FTS5 + BM25 ranking), 'file_history' (writes vs reads), 'error_history' (failed commands/tests). Pass conversationId to scope to current project or allScopes=true for all projects.",
    annotations: { title: "List or Search Past Sessions", ...READ_ONLY_LOCAL },
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "AND keywords, regex, file path, or error text. Omit in text mode to list." },
        mode: { type: "string", enum: ["text", "bm25", "file_history", "error_history"], default: "text", description: "'text', 'bm25', 'file_history', or 'error_history'." },
        scope: { type: "string", enum: ["all", "user", "assistant", "artifacts", "swarm"], default: "all", description: "Text sub-scope." },
        regex: { type: "boolean", default: false, description: "Case-insensitive regex in text mode." },
        conversationId: { type: "string", description: "Current session UUID (restricts to project scope and excludes self)." },
        allScopes: { type: "boolean", default: false, description: "Search across all projects." },
        sessionId: { type: "string", description: "Restrict to one session UUID or prefix (>=4 chars)." },
        workspace: { type: "string", description: "Optional workspace path filter." },
        includeChildren: { type: "boolean", default: false, description: "Include subagent/Swarm children." },
        excludeSessionId: { type: "string", description: "Comma-separated IDs/prefixes to exclude." },
        sinceDays: { type: "number", minimum: 0, description: "Only sessions within last N days." },
        maxSessions: { type: "integer", minimum: 1, maximum: 25, description: "Max sessions (default 10)." },
        maxChars: { type: "integer", minimum: 200, maximum: 8200, description: "Char cap (default 8200)." },
      },
    },
  },
  {
    name: "read_session",
    description:
      "Read one local Antigravity session by UUID or prefix (>=4 chars): 'digest', 'turns' (hydrated, charOffset paging), 'artifacts', or 'swarm' (newest-first).",
    annotations: { title: "Read Past Session", ...READ_ONLY_LOCAL },
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string", minLength: 1, description: "Session UUID or prefix (>=4 chars)." },
        mode: { type: "string", enum: ["digest", "turns", "artifacts", "swarm"], default: "digest", description: "View mode." },
        startStep: { type: "integer", minimum: 0, description: "turns: start step." },
        endStep: { type: "integer", minimum: 0, description: "turns: end step." },
        tailTurns: { type: "integer", minimum: 1, maximum: 40, description: "turns: last N turns." },
        charOffset: { type: "integer", minimum: 0, description: "turns: paging offset." },
        includeTools: { type: "boolean", default: false, description: "turns: tool counts." },
        includeThinking: { type: "boolean", default: false, description: "turns: thinking excerpt." },
        artifactName: { type: "string", description: "artifacts: filename (omit to list)." },
        startLine: { type: "integer", minimum: 1, description: "artifacts: start line." },
        endLine: { type: "integer", minimum: 1, description: "artifacts: end line." },
        tailMessages: { type: "integer", minimum: 1, maximum: 100, description: "swarm: last N messages." },
        startSeq: { type: "integer", minimum: 1, description: "swarm: start #seq." },
        endSeq: { type: "integer", minimum: 1, description: "swarm: end #seq." },
        query: { type: "string", description: "swarm: filter text/agent." },
        maxChars: { type: "integer", minimum: 200, maximum: 8200, description: "Char cap (default 8200)." },
      },
      required: ["sessionId"],
    },
  },
  {
    name: "memory_dashboard",
    description:
      "Open the interactive agy-recall Dashboard (side pane / sidebar) to inspect shared project & global blackboards, session archive coverage, latency metrics, and estimated token cost.",
    annotations: { title: "Memory Dashboard", ...READ_ONLY_LOCAL },
    _meta: DASHBOARD_PANE_META,
    inputSchema: {
      type: "object",
      properties: {
        conversationId: {
          type: "string",
          description: "Optional current session UUID to highlight its project scope.",
        },
      },
    },
  },
  {
    name: "dashboard_get_state",
    description: "App-only: fetch refreshed Memory Dashboard state.",
    annotations: { title: "Dashboard Refresh", ...READ_ONLY_LOCAL },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        conversationId: { type: "string" },
      },
    },
  },
  {
    name: "dashboard_save_entry",
    description: "App-only: create or update one Project Blackboard entry.",
    annotations: {
      title: "Dashboard Save Entry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        scopeKey: { type: "string" },
        key: { type: "string" },
        title: { type: "string" },
        body: { type: "string" },
        ttlDays: { type: "number", minimum: 0, maximum: 3650 },
        expectedRevision: { type: "string" },
      },
      required: ["scopeKey", "key", "body"],
    },
  },
  {
    name: "dashboard_delete_entry",
    description: "App-only: delete one Project Blackboard entry.",
    annotations: {
      title: "Dashboard Delete Entry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        scopeKey: { type: "string" },
        key: { type: "string" },
        expectedRevision: { type: "string" },
      },
      required: ["scopeKey", "key", "expectedRevision"],
    },
  },
  {
    name: "dashboard_search",
    description: "App-only: run a live archive search playground query.",
    annotations: { title: "Dashboard Search", ...READ_ONLY_LOCAL },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string" },
        mode: { type: "string", enum: ["text", "bm25", "file_history", "error_history"], default: "text" },
        scopeKey: { type: "string" },
        allScopes: { type: "boolean", default: true },
        maxSessions: { type: "integer", minimum: 1, maximum: 25, default: 10 },
      },
      required: ["query"],
    },
  },
  {
    name: "dashboard_clear_telemetry",
    description: "App-only: clear telemetry.jsonl audit history.",
    annotations: {
      title: "Dashboard Clear Telemetry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "dashboard_rename_scope",
    description: "App-only: set or clear a custom display label for a project scope.",
    annotations: {
      title: "Dashboard Rename Project",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        scopeKey: { type: "string" },
        label: { type: "string" },
      },
      required: ["scopeKey", "label"],
    },
  },
  {
    name: "dashboard_read_session",
    description: "App-only: inspect a single session's digest, artifacts, turns, or swarm messages without spending model tokens.",
    annotations: { title: "Dashboard Read Session", ...READ_ONLY_LOCAL },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        sessionId: { type: "string" },
        mode: { type: "string", enum: ["digest", "turns", "artifacts", "swarm"], default: "digest" },
        maxChars: { type: "integer", minimum: 200, maximum: 8200, default: 8200 },
      },
      required: ["sessionId"],
    },
  },
  {
    name: "dashboard_prune_expired",
    description: "App-only: permanently remove expired blackboard handoff entries across all boards.",
    annotations: {
      title: "Dashboard Prune Expired",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "dashboard_dismiss_playbook",
    description: "App-only: dismiss one or more mined playbook candidates so they do not reappear in Suggestions.",
    annotations: {
      title: "Dashboard Dismiss Playbook",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        candidateId: { type: "string", minLength: 1 },
        candidateIds: { type: "array", items: { type: "string", minLength: 1 } },
        dismissAll: { type: "boolean", default: false },
      },
    },
  },
];

export interface ExecuteToolOptions {
  dataDir?: string;
  boardsHome?: string;
}

function asString(v: unknown): string {
  return typeof v === "string" ? v : v === undefined || v === null ? "" : String(v);
}

function asOptionalNumber(v: unknown): number | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

function parseStrictBool(v: unknown, name: string): { value: boolean; error?: string } {
  if (v === undefined || v === null) return { value: false };
  if (typeof v === "boolean") return { value: v };
  if (typeof v === "string") {
    const norm = v.trim().toLowerCase();
    if (norm === "" || norm === "false" || norm === "0") return { value: false };
    if (norm === "true" || norm === "1") return { value: true };
  }
  return { value: false, error: `Error: Invalid boolean value "${String(v)}" for ${name}. Expected true or false.` };
}

function resolveBoardToolScope(opts: {
  rawScope: string;
  conversationId: string;
  dataDir: string;
  defaultScope: "all" | "project";
}): { scope: ScopeKey; includeGlobal: boolean; source?: BoardSourceRef; error?: string } {
  const scopeStr = opts.rawScope.trim() || opts.defaultScope;
  const cid = opts.conversationId.trim();

  if (scopeStr === "global") {
    const source = cid ? { client: "cli" as const, conversationId: cid } : undefined;
    return { scope: { kind: "global" }, includeGlobal: false, source };
  }

  const explicit = parseExplicitScopeKey(scopeStr);
  if (explicit) {
    let source: BoardSourceRef | undefined;
    if (cid) {
      const ctx = resolveConversationContext({ conversationId: cid, overrideDataDir: opts.dataDir });
      source = { client: ctx.scopeKey.kind !== "unresolved" ? ctx.client : "cli", conversationId: cid };
    }
    return { scope: explicit, includeGlobal: false, source };
  }

  if (scopeStr !== "project" && scopeStr !== "all") {
    return {
      scope: { kind: "unresolved" },
      includeGlobal: false,
      error: `Error: Invalid scope "${scopeStr}". Expected "project", "global", "all", or an explicit scope key.`,
    };
  }

  if (!cid) {
    return {
      scope: { kind: "unresolved" },
      includeGlobal: false,
      error:
        'Error: Pass conversationId (from [agy-recall] startup header) or scope="global" so board access stays isolated to the right project.',
    };
  }

  const ctx = resolveConversationContext({ conversationId: cid, overrideDataDir: opts.dataDir });
  if (ctx.scopeKey.kind === "unresolved") {
    return {
      scope: ctx.scopeKey,
      includeGlobal: false,
      error: `Error: Could not resolve project scope for conversation "${cid}"${ctx.diagnostic ? ` (${ctx.diagnostic})` : ""}.`,
    };
  }

  return {
    scope: ctx.scopeKey,
    includeGlobal: scopeStr === "all",
    source: { client: ctx.client, conversationId: cid },
  };
}

function recordToolTelemetry(
  name: string,
  t0: number,
  result: ToolResult,
  scope: string,
  boardsHome: string,
  queryPreview?: string,
): ToolResult {
  const durationMs = Math.round((performance.now() - t0) * 10) / 10;
  const bytes = Buffer.byteLength(result.text, "utf8");
  const estTokens = estimateTokens(bytes);
  const rawBytes = result.rawBytes && result.rawBytes > 0 ? result.rawBytes : undefined;
  let savedEstTokens = 0;
  if (!result.isError && rawBytes !== undefined) {
    savedEstTokens = Math.max(0, estimateTokens(rawBytes) - estTokens);
  } else if (
    !result.isError &&
    name === "board_read" &&
    bytes > 120 &&
    !result.text.includes("No active entries")
  ) {
    savedEstTokens = BLACKBOARD_HIT_SAVED_TOKENS;
  }
  const incomplete = result.text.includes("INCOMPLETE SCAN");
  recordTelemetryEvent(
    {
      ts: new Date().toISOString(),
      kind: "tool",
      name,
      scope,
      durationMs,
      bytes,
      estTokens,
      ...(rawBytes !== undefined ? { rawBytes } : {}),
      savedEstTokens,
      isError: result.isError,
      ...(incomplete ? { incomplete: true } : {}),
      ...(queryPreview ? { queryPreview: queryPreview.slice(0, 80) } : {}),
    },
    boardsHome,
  );
  return result;
}

export function executeToolResult(
  name: string,
  rawArgs: Record<string, unknown> = {},
  opts: ExecuteToolOptions = {},
): ToolResult {
  const dataDir = opts.dataDir ?? "";
  const boardsHome = opts.boardsHome ?? "";
  const args = rawArgs && typeof rawArgs === "object" ? rawArgs : {};

  switch (name) {
    case "board_read": {
      const t0 = performance.now();
      const resolved = resolveBoardToolScope({
        rawScope: asString(args.scope),
        conversationId: asString(args.conversationId),
        dataDir,
        defaultScope: "all",
      });
      if (resolved.error) {
        return recordToolTelemetry(name, t0, { text: resolved.error, isError: true }, "unresolved", boardsHome);
      }
      const keys = Array.isArray(args.keys)
        ? (args.keys as unknown[]).map(asString).filter(Boolean)
        : typeof args.keys === "string" && args.keys.trim()
          ? args.keys.split(",").map((s) => s.trim()).filter(Boolean)
          : undefined;
      const includeExpiredFlag = parseStrictBool(args.includeExpired, "includeExpired");
      if (includeExpiredFlag.error) {
        return recordToolTelemetry(name, t0, { text: includeExpiredFlag.error, isError: true }, "unresolved", boardsHome);
      }
      const query = asString(args.query);
      const res = boardReadResult({
        scope: resolved.scope,
        includeGlobal: resolved.includeGlobal,
        includeExpired: includeExpiredFlag.value,
        keys,
        query,
        offset: asOptionalNumber(args.offset),
        maxChars: asOptionalNumber(args.maxChars),
        boardsHome,
      });
      return recordToolTelemetry(name, t0, res, formatScopeKey(resolved.scope), boardsHome, query || undefined);
    }
    case "board_post": {
      const t0 = performance.now();
      const deleteFlag = parseStrictBool(args.delete, "delete");
      if (deleteFlag.error) {
        return recordToolTelemetry(name, t0, { text: deleteFlag.error, isError: true }, "unresolved", boardsHome);
      }
      const resolved = resolveBoardToolScope({
        rawScope: asString(args.scope),
        conversationId: asString(args.conversationId),
        dataDir,
        defaultScope: "project",
      });
      if (resolved.error) {
        return recordToolTelemetry(name, t0, { text: resolved.error, isError: true }, "unresolved", boardsHome);
      }
      const step = asOptionalNumber(args.step);
      const key = asString(args.key);
      const source: BoardSourceRef | undefined = resolved.source
        ? { ...resolved.source, ...(step !== undefined && step >= 0 ? { step: Math.floor(step) } : {}) }
        : undefined;
      const res = boardPostResult({
        scope: resolved.scope,
        key,
        title: asString(args.title),
        body: asString(args.body),
        ttlDays: asOptionalNumber(args.ttlDays),
        delete: deleteFlag.value,
        expectedRevision: asString(args.expectedRevision),
        source,
        boardsHome,
      });
      return recordToolTelemetry(
        name,
        t0,
        res,
        formatScopeKey(resolved.scope),
        boardsHome,
        key ? `${deleteFlag.value ? "delete" : "post"}:${key}` : undefined,
      );
    }
    case "search_sessions": {
      const t0 = performance.now();
      const regexFlag = parseStrictBool(args.regex, "regex");
      const allScopesFlag = parseStrictBool(args.allScopes, "allScopes");
      const includeChildrenFlag = parseStrictBool(args.includeChildren, "includeChildren");
      const boolErr = regexFlag.error || allScopesFlag.error || includeChildrenFlag.error;
      if (boolErr) {
        return recordToolTelemetry(name, t0, { text: boolErr, isError: true }, "unresolved", boardsHome);
      }
      const query = asString(args.query);
      const scopeLabel = allScopesFlag.value
        ? "all-scopes"
        : asString(args.scopeKey) || (asString(args.conversationId) ? `conv:${asString(args.conversationId).slice(0, 8)}` : asString(args.workspace) || "scoped");
      const res = searchSessionsResult({
        dataDir,
        query,
        mode: asString(args.mode) || "text",
        scope: asString(args.scope) || "all",
        regex: regexFlag.value,
        conversationId: asString(args.conversationId),
        scopeKey: asString(args.scopeKey),
        allScopes: allScopesFlag.value,
        sessionId: asString(args.sessionId),
        workspace: asString(args.workspace),
        includeChildren: includeChildrenFlag.value,
        excludeSessionId: asString(args.excludeSessionId),
        sinceDays: Number(args.sinceDays) || 0,
        maxSessions: asOptionalNumber(args.maxSessions),
        maxChars: asOptionalNumber(args.maxChars),
      });
      return recordToolTelemetry(name, t0, res, scopeLabel, boardsHome, query || "(list)");
    }
    case "read_session": {
      const t0 = performance.now();
      const includeToolsFlag = parseStrictBool(args.includeTools, "includeTools");
      const includeThinkingFlag = parseStrictBool(args.includeThinking, "includeThinking");
      const boolErr = includeToolsFlag.error || includeThinkingFlag.error;
      if (boolErr) {
        return recordToolTelemetry(name, t0, { text: boolErr, isError: true }, "unresolved", boardsHome);
      }
      const sessionId = asString(args.sessionId);
      const mode = asString(args.mode) || "digest";
      const res = readSessionResult({
        dataDir,
        sessionId,
        mode,
        startStep: typeof args.startStep === "number" ? args.startStep : null,
        endStep: typeof args.endStep === "number" ? args.endStep : null,
        tailTurns: asOptionalNumber(args.tailTurns),
        charOffset: typeof args.charOffset === "number" ? args.charOffset : 0,
        includeTools: includeToolsFlag.value,
        includeThinking: includeThinkingFlag.value,
        artifactName: asString(args.artifactName),
        startLine: asOptionalNumber(args.startLine),
        endLine: asOptionalNumber(args.endLine),
        tailMessages: asOptionalNumber(args.tailMessages),
        startSeq: typeof args.startSeq === "number" ? args.startSeq : null,
        endSeq: typeof args.endSeq === "number" ? args.endSeq : null,
        query: asString(args.query),
        maxChars: asOptionalNumber(args.maxChars),
      });
      return recordToolTelemetry(
        name,
        t0,
        res,
        sessionId ? `session:${sessionId.slice(0, 8)}` : "unresolved",
        boardsHome,
        `mode:${mode}`,
      );
    }
    case "memory_dashboard": {
      const state = collectDashboardState(
        {
          conversationId: asString(args.conversationId),
          dataDir,
          boardsHome,
        },
        TOOL_DEFINITIONS,
      );
      const summary = [
        `agy-recall Dashboard ready (${state.totalEntries} shared entry/entries across ${state.boards.length} board(s)).`,
        `Archive: ${state.archive.totalSessions} session(s) (${state.archive.coverageLabel}).`,
        `Baseline overhead: ~${state.baselineTokens.totalFixedEstTokens} tokens/turn (saving ~${state.baselineTokens.lazySavedEstTokens} tokens via lazy schemas).`,
        `Recorded activity: ${state.telemetry.totalEvents} event(s), ~${state.telemetry.totalEstTokens} est. tokens total.`,
      ].join("\n");
      return {
        text: summary,
        isError: false,
        structuredContent: state as unknown as Record<string, unknown>,
      };
    }
    case "dashboard_get_state": {
      const state = collectDashboardState(
        {
          conversationId: asString(args.conversationId),
          dataDir,
          boardsHome,
        },
        TOOL_DEFINITIONS,
      );
      return {
        text: `Dashboard state refreshed (${state.totalEntries} entries, ${state.telemetry.totalEvents} events).`,
        isError: false,
        structuredContent: state as unknown as Record<string, unknown>,
      };
    }
    case "dashboard_save_entry": {
      const scopeKeyRaw = asString(args.scopeKey);
      const parsedScope = parseExplicitScopeKey(scopeKeyRaw);
      if (!parsedScope) {
        const msg = `Error: Invalid scopeKey "${scopeKeyRaw}".`;
        const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg,
          isError: true,
          structuredContent: { ok: false, message: msg, state },
        };
      }
      const res = boardPostResult({
        scope: parsedScope,
        key: asString(args.key),
        title: asString(args.title),
        body: asString(args.body),
        ttlDays: asOptionalNumber(args.ttlDays),
        expectedRevision: asString(args.expectedRevision),
        boardsHome,
      });
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      return {
        text: res.text,
        isError: res.isError,
        structuredContent: { ok: !res.isError, message: res.text, state },
      };
    }
    case "dashboard_delete_entry": {
      const scopeKeyRaw = asString(args.scopeKey);
      const parsedScope = parseExplicitScopeKey(scopeKeyRaw);
      if (!parsedScope) {
        const msg = `Error: Invalid scopeKey "${scopeKeyRaw}".`;
        const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg,
          isError: true,
          structuredContent: { ok: false, message: msg, state },
        };
      }
      const res = boardPostResult({
        scope: parsedScope,
        key: asString(args.key),
        delete: true,
        expectedRevision: asString(args.expectedRevision),
        boardsHome,
      });
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      return {
        text: res.text,
        isError: res.isError,
        structuredContent: { ok: !res.isError, message: res.text, state },
      };
    }
    case "dashboard_search": {
      const t0 = performance.now();
      const scopeKey = asString(args.scopeKey);
      const allScopes =
        args.allScopes === undefined ? !scopeKey : parseStrictBool(args.allScopes, "allScopes").value;
      const res = searchSessionsResult({
        dataDir,
        query: asString(args.query),
        mode: asString(args.mode) || "text",
        scopeKey: allScopes ? "" : scopeKey,
        allScopes,
        maxSessions: asOptionalNumber(args.maxSessions) ?? 10,
      });
      const durationMs = Math.round((performance.now() - t0) * 10) / 10;
      const bytes = Buffer.byteLength(res.text, "utf8");
      const estTokens = estimateTokens(bytes);
      return {
        text: res.text,
        isError: res.isError,
        structuredContent: {
          text: res.text,
          isError: res.isError,
          durationMs,
          bytes,
          estTokens,
        },
      };
    }
    case "dashboard_clear_telemetry": {
      clearTelemetryEvents(boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      return {
        text: "Telemetry log cleared.",
        isError: false,
        structuredContent: { ok: true, message: "Telemetry log cleared.", state },
      };
    }
    case "dashboard_rename_scope": {
      const scopeKeyRaw = asString(args.scopeKey).trim();
      const parsedScope = parseExplicitScopeKey(scopeKeyRaw);
      if (!parsedScope || parsedScope.kind === "global") {
        const msg = `Error: Invalid project scopeKey "${scopeKeyRaw}".`;
        const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg,
          isError: true,
          structuredContent: { ok: false, message: msg, state },
        };
      }
      const label = asString(args.label).trim();
      saveScopeLabel(scopeKeyRaw, label, boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      const msg = label
        ? `Renamed "${scopeKeyRaw}" to "${label}".`
        : `Reset "${scopeKeyRaw}" to its auto-detected name.`;
      return {
        text: msg,
        isError: false,
        structuredContent: { ok: true, message: msg, state },
      };
    }
    case "dashboard_read_session": {
      const t0 = performance.now();
      const sessionId = asString(args.sessionId).trim();
      const mode = asString(args.mode) || "digest";
      const res = readSessionResult({
        dataDir,
        sessionId,
        mode,
        maxChars: asOptionalNumber(args.maxChars) ?? 8200,
      });
      const durationMs = Math.round((performance.now() - t0) * 10) / 10;
      const bytes = Buffer.byteLength(res.text, "utf8");
      const estTokens = estimateTokens(bytes);
      return {
        text: res.text,
        isError: res.isError,
        structuredContent: {
          sessionId,
          mode,
          text: res.text,
          isError: res.isError,
          durationMs,
          bytes,
          estTokens,
        },
      };
    }
    case "dashboard_prune_expired": {
      const pruned = pruneExpiredBoardEntries(boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      const msg =
        pruned.prunedCount > 0
          ? `Pruned ${pruned.prunedCount} expired entry/entries.`
          : "No expired entries to prune.";
      return {
        text: msg,
        isError: false,
        structuredContent: { ok: true, prunedCount: pruned.prunedCount, message: msg, state },
      };
    }
    case "dashboard_dismiss_playbook": {
      const dismissAllFlag = parseStrictBool(args.dismissAll, "dismissAll");
      if (dismissAllFlag.error) {
        const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: dismissAllFlag.error,
          isError: true,
          structuredContent: { ok: false, message: dismissAllFlag.error, state },
        };
      }
      if (dismissAllFlag.value) {
        const { entries: catalog } = loadMultiClientCatalog(dataDir);
        const currentState = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        const savedPlaybookKeys = new Set(currentState.playbooks.saved.map((e) => e.key));
        const allMined = minePlaybookCandidates({
          catalog,
          scopeLabels: new Map(),
          savedPlaybookKeys,
          boardsHome,
          maxCandidates: Number.MAX_SAFE_INTEGER,
        });
        const allIds = allMined.candidates.map((c) => c.id);
        if (allIds.length > 0) {
          dismissPlaybookCandidates(allIds, boardsHome);
        }
        const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        const msg =
          allIds.length > 0
            ? `Dismissed all ${allIds.length} playbook candidate(s).`
            : "No pending playbook candidates to dismiss.";
        return {
          text: msg,
          isError: false,
          structuredContent: { ok: true, message: msg, state },
        };
      }

      const ids: string[] = [];
      if (Array.isArray(args.candidateIds)) {
        for (const item of args.candidateIds) {
          const id = asString(item).trim();
          if (id) ids.push(id);
        }
      }
      const singleId = asString(args.candidateId).trim();
      if (singleId) ids.push(singleId);
      const uniqueIds = [...new Set(ids)];
      if (uniqueIds.length === 0) {
        const msg = "Error: candidateId, candidateIds, or dismissAll=true is required.";
        const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg,
          isError: true,
          structuredContent: { ok: false, message: msg, state },
        };
      }
      dismissPlaybookCandidates(uniqueIds, boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      const msg = `Dismissed ${uniqueIds.length} playbook candidate(s).`;
      return {
        text: msg,
        isError: false,
        structuredContent: { ok: true, message: msg, state },
      };
    }
    default:
      return { text: `Error: Unknown tool: ${name}`, isError: true };
  }
}

export function executeTool(
  name: string,
  rawArgs: Record<string, unknown> = {},
  opts: ExecuteToolOptions = {},
): string {
  return executeToolResult(name, rawArgs, opts).text;
}
