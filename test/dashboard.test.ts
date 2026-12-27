import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { boardPostResult, boardReadResult, detectSecretPattern, parseBoardEntryFile, serializeBoardEntry } from "../src/board.js";
import { DASHBOARD_MIME_TYPE, DASHBOARD_RESOURCE_URI, computeCommonWorkspaceParentLabel, loadScopeLabels } from "../src/dashboard.js";
import { getFtsIndexStats } from "../src/fts-index.js";
import { minePlaybookCandidates } from "../src/playbooks.js";
import { searchSessionsResult } from "../src/search.js";
import { renderBoardSnapshotSection } from "../src/snapshot.js";
import { loadMultiClientCatalog } from "../src/store.js";
import {
  BLACKBOARD_HIT_SAVED_TOKENS,
  clearTelemetryEvents,
  estimateTokens,
  readTelemetryEvents,
  recordTelemetryEvent,
  summarizeTelemetry,
} from "../src/telemetry.js";
import { executeToolResult } from "../src/tools.js";
import { clearTraceCaches, extractSessionTraceDoc } from "../src/trace.js";
import type { SessionEntry } from "../src/types.js";

function withTempDir(fn: (dir: string) => void | Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-mem-dash-test-"));
  const cleanup = () => fs.rmSync(dir, { recursive: true, force: true });
  try {
    const res = fn(dir);
    if (res && typeof (res as Promise<void>).then === "function") {
      return (res as Promise<void>).finally(cleanup);
    }
    cleanup();
    return Promise.resolve();
  } catch (err) {
    cleanup();
    throw err;
  }
}

test("telemetry estimates tokens, computes p50/p95, and clears cleanly", () =>
  withTempDir((tmpDir) => {
    assert.equal(estimateTokens(0), 0);
    assert.equal(estimateTokens(10), 3);
    assert.equal(estimateTokens(400), 100);

    const now = Date.now();
    const mkIso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

    recordTelemetryEvent(
      {
        ts: mkIso(-1000),
        kind: "hook",
        name: "SessionStart",
        scope: "project/test",
        durationMs: 12,
        bytes: 400,
        estTokens: 100,
        isError: false,
        boardMode: "inline",
        entryCount: 2,
      },
      tmpDir,
    );

    const toolDurations = [5, 10, 15, 20, 100];
    for (let i = 0; i < toolDurations.length; i += 1) {
      recordTelemetryEvent(
        {
          ts: mkIso(-500 + i * 10),
          kind: "tool",
          name: "search_sessions",
          scope: "all-scopes",
          durationMs: toolDurations[i]!,
          bytes: 800,
          estTokens: 200,
          isError: i === 4,
          incomplete: i === 4,
          queryPreview: `q${i}`,
        },
        tmpDir,
      );
    }

    const events = readTelemetryEvents(tmpDir, 50);
    assert.equal(events.length, 6);

    const summary = summarizeTelemetry(events, now);
    assert.equal(summary.totalEvents, 6);
    assert.equal(summary.hookCount, 1);
    assert.equal(summary.toolCount, 5);
    assert.equal(summary.errorCount, 1);
    assert.equal(summary.incompleteCount, 1);
    assert.equal(summary.totalEstTokens, 1100);
    assert.equal(summary.hookLatency.p50Ms, 12);
    assert.equal(summary.toolLatency.p50Ms, 15);
    assert.equal(summary.toolLatency.p95Ms, 100);
    assert.equal(summary.byTool.length, 2);
    assert.equal(summary.byDay.length, 7);

    clearTelemetryEvents(tmpDir);
    assert.equal(readTelemetryEvents(tmpDir, 50).length, 0);
  }));

test("dashboard tools CRUD entries, search without polluting telemetry, and return structured state", () =>
  withTempDir((tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    fs.mkdirSync(path.join(dataDir, "brain"), { recursive: true });

    // Empty launch `{}`
    const init = executeToolResult("memory_dashboard", {}, { dataDir, boardsHome });
    assert.equal(init.isError, false);
    assert.ok(init.structuredContent);
    const initState = init.structuredContent as Record<string, unknown>;
    assert.ok(Array.isArray(initState.boards));
    assert.ok(initState.archive && typeof initState.archive === "object");
    assert.ok(initState.backends && typeof initState.backends === "object");
    assert.ok(initState.baselineTokens && typeof initState.baselineTokens === "object");
    assert.ok(initState.telemetry && typeof initState.telemetry === "object");

    // Save entry via dashboard_save_entry
    const saveRes = executeToolResult(
      "dashboard_save_entry",
      {
        scopeKey: "global",
        key: "style-guide",
        title: "Style Guide",
        body: "Prefer strict TypeScript.",
      },
      { dataDir, boardsHome },
    );
    assert.equal(saveRes.isError, false);
    const savedState = (saveRes.structuredContent as { state: { totalEntries: number; boards: Array<{ scopeKey: string; entries: Array<{ key: string; revision: string }> }> } }).state;
    assert.equal(savedState.totalEntries, 1);
    const globalBoard = savedState.boards.find((b) => b.scopeKey === "global");
    assert.ok(globalBoard);
    const rev = globalBoard.entries.find((e) => e.key === "style-guide")?.revision;
    assert.ok(rev);

    // Search playground should succeed and NOT record telemetry
    const searchRes = executeToolResult(
      "dashboard_search",
      { query: "nonexistent-needle", allScopes: true },
      { dataDir, boardsHome },
    );
    assert.equal(searchRes.isError, false);
    assert.ok(typeof (searchRes.structuredContent as { durationMs?: number }).durationMs === "number");

    // Delete entry via dashboard_delete_entry
    const delRes = executeToolResult(
      "dashboard_delete_entry",
      { scopeKey: "global", key: "style-guide", expectedRevision: rev },
      { dataDir, boardsHome },
    );
    assert.equal(delRes.isError, false);
    const afterDelState = (delRes.structuredContent as { state: { totalEntries: number } }).state;
    assert.equal(afterDelState.totalEntries, 0);

    // Verify none of the dashboard_* calls polluted telemetry
    assert.equal(readTelemetryEvents(boardsHome, 100).length, 0);

    // Core tool call SHOULD record telemetry
    const coreRes = executeToolResult("board_read", { scope: "global" }, { dataDir, boardsHome });
    assert.equal(coreRes.isError, false);
    assert.equal(readTelemetryEvents(boardsHome, 100).length, 1);

    // Clear telemetry via dashboard_clear_telemetry
    const clearRes = executeToolResult("dashboard_clear_telemetry", {}, { dataDir, boardsHome });
    assert.equal(clearRes.isError, false);
    assert.equal(readTelemetryEvents(boardsHome, 100).length, 0);
  }));

test("MCP stdio server advertises resources capability and serves ui://agy-recall/dashboard.html", async () => {
  const mcpServerPath = path.resolve(process.cwd(), "dist", "mcp-server.mjs");
  const child = spawn(process.execPath, ["--no-warnings=ExperimentalWarning", mcpServerPath], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses: Array<{ id: number | null; result?: Record<string, unknown>; error?: { code: number; message: string } }> = [];
  let buf = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buf += chunk;
    let nl = buf.indexOf("\n");
    while (nl >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) responses.push(JSON.parse(line));
      nl = buf.indexOf("\n");
    }
  });

  const send = (obj: unknown) => child.stdin.write(`${JSON.stringify(obj)}\n`);
  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {} } });
  send({ jsonrpc: "2.0", id: 2, method: "resources/list" });
  send({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: DASHBOARD_RESOURCE_URI } });
  send({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "ui://agy-recall/missing.html" } });
  child.stdin.end();

  await new Promise((resolve) => child.on("close", resolve));

  assert.equal(responses.length, 4);
  const initCaps = (responses[0]?.result?.capabilities ?? {}) as Record<string, unknown>;
  assert.ok(initCaps.resources, "initialize must advertise resources capability");

  const resources = (responses[1]?.result?.resources ?? []) as Array<{ uri: string; mimeType: string }>;
  assert.equal(resources.length, 1);
  assert.equal(resources[0]?.uri, DASHBOARD_RESOURCE_URI);
  assert.equal(resources[0]?.mimeType, DASHBOARD_MIME_TYPE);

  const contents = (responses[2]?.result?.contents ?? []) as Array<{ uri: string; mimeType: string; text: string }>;
  assert.equal(contents.length, 1);
  assert.equal(contents[0]?.uri, DASHBOARD_RESOURCE_URI);
  assert.equal(contents[0]?.mimeType, DASHBOARD_MIME_TYPE);
  assert.ok(contents[0]!.text.includes("<!doctype html>"));
  assert.ok(contents[0]!.text.length < 10 * 1024 * 1024);

  assert.equal(responses[3]?.error?.code, -32002);
});

test("multi-folder projects auto-label from common parent and dashboard_rename_scope persists custom labels", () =>
  withTempDir(async (tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    fs.mkdirSync(dataDir, { recursive: true });

    // Unit checks for common parent computation
    assert.equal(
      computeCommonWorkspaceParentLabel([
        "/Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/rfc",
        "/Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/xrds",
        "/Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/docs",
      ]),
      "crossplane-project",
    );
    assert.equal(
      computeCommonWorkspaceParentLabel([
        "/Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/rfc",
        "/Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/xrds",
        "/Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/docs",
        "/Users/alice/OneDrive/Performance Reviews",
      ]),
      "crossplane-project",
    );
    assert.equal(
      computeCommonWorkspaceParentLabel([
        "/Users/alice/Projects/app-a",
        "/Users/alice/Projects/app-b",
      ]),
      "",
    );
    assert.equal(
      computeCommonWorkspaceParentLabel([
        "/Users/alice/GitLab/gitlab.servicenow.net/repo-a",
        "/Users/alice/GitLab/gitlab.servicenow.net/repo-b",
      ]),
      "",
    );

    // Build a real conversation_summaries.db if node:sqlite is available
    let hasSqlite = false;
    try {
      const sqliteMod = await import("node:sqlite");
      if (typeof sqliteMod.DatabaseSync === "function") {
        hasSqlite = true;
        const db = new sqliteMod.DatabaseSync(path.join(dataDir, "conversation_summaries.db"));
        db.exec(`
          CREATE TABLE conversation_summaries (
            conversation_id TEXT,
            title TEXT,
            preview TEXT,
            step_count INTEGER,
            last_modified_time TEXT,
            workspace_uris TEXT,
            status TEXT,
            project_id TEXT,
            app_data_dir TEXT,
            not_fully_idle INTEGER,
            parent_conversation_id TEXT,
            nesting_depth INTEGER,
            last_user_input_time TEXT
          );
        `);
        const uris = JSON.stringify([
          "file:///Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/rfc",
          "file:///Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/xrds",
          "file:///Users/alice/GitLab/gitlab.servicenow.net/crossplane-project/docs",
        ]);
        db.prepare(
          "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          "11111111-1111-1111-1111-111111111111",
          "Test Crossplane",
          "Preview",
          10,
          new Date().toISOString(),
          uris,
          "IDLE",
          "90ab9ed6-0bbd-4b1c-9e0f-1ab03ac6fef3",
          "antigravity",
          0,
          "",
          0,
          new Date().toISOString(),
        );
        db.close();
      }
    } catch {
      hasSqlite = false;
    }

    if (!hasSqlite) return;

    const scopeKey = "project/90ab9ed6-0bbd-4b1c-9e0f-1ab03ac6fef3";
    const initial = executeToolResult("dashboard_get_state", {}, { dataDir, boardsHome });
    const initProjects = (initial.structuredContent as {
      archive: { projects: Array<{ scopeKey: string; label: string; workspaces: string[]; hasCustomLabel: boolean }> };
    }).archive.projects;
    const cp = initProjects.find((p) => p.scopeKey === scopeKey);
    assert.ok(cp);
    assert.equal(cp.label, "crossplane-project");
    assert.deepEqual(cp.workspaces, ["rfc", "xrds", "docs"]);
    assert.equal(cp.hasCustomLabel, false);

    // Save a board entry so we can verify board labels stay in sync with custom overrides
    executeToolResult("dashboard_save_entry", { scopeKey, key: "notes", body: "hello" }, { dataDir, boardsHome });

    // Rename via app-only tool
    const renamed = executeToolResult(
      "dashboard_rename_scope",
      { scopeKey, label: "Crossplane" },
      { dataDir, boardsHome },
    );
    assert.equal(renamed.isError, false);
    assert.equal(loadScopeLabels(boardsHome)[scopeKey], "Crossplane");
    const renState = (renamed.structuredContent as {
      state: {
        archive: { projects: Array<{ scopeKey: string; label: string; hasCustomLabel: boolean }> };
        boards: Array<{ scopeKey: string; label: string }>;
      };
    }).state;
    assert.equal(renState.archive.projects.find((p) => p.scopeKey === scopeKey)?.label, "Crossplane");
    assert.equal(renState.archive.projects.find((p) => p.scopeKey === scopeKey)?.hasCustomLabel, true);
    assert.equal(renState.boards.find((b) => b.scopeKey === scopeKey)?.label, "Crossplane");

    // Reset back to auto-detected label
    const reset = executeToolResult(
      "dashboard_rename_scope",
      { scopeKey, label: "" },
      { dataDir, boardsHome },
    );
    assert.equal(reset.isError, false);
    assert.equal(loadScopeLabels(boardsHome)[scopeKey], undefined);
    const resetState = (reset.structuredContent as {
      state: {
        archive: { projects: Array<{ scopeKey: string; label: string; hasCustomLabel: boolean }> };
        boards: Array<{ scopeKey: string; label: string }>;
      };
    }).state;
    assert.equal(resetState.archive.projects.find((p) => p.scopeKey === scopeKey)?.label, "crossplane-project");
    assert.equal(resetState.archive.projects.find((p) => p.scopeKey === scopeKey)?.hasCustomLabel, false);
    assert.equal(resetState.boards.find((b) => b.scopeKey === scopeKey)?.label, "crossplane-project");

    // Ensure rename tool did NOT pollute telemetry
    assert.equal(readTelemetryEvents(boardsHome, 50).length, 0);
  }));

test("secret-pattern guard blocks credentials without echoing them", () =>
  withTempDir((tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    fs.mkdirSync(path.join(dataDir, "brain"), { recursive: true });

    const ghToken = "ghp_" + "A".repeat(36);
    const awsKey = "AKIA" + "0123456789ABCDEF";
    const pemKey = "-----BEGIN RSA PRIVATE KEY-----\nMIIE...\n-----END RSA PRIVATE KEY-----";
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

    assert.equal(detectSecretPattern(ghToken), "GitHub token");
    assert.equal(detectSecretPattern(awsKey), "AWS access key");
    assert.equal(detectSecretPattern(pemKey), "PEM private key");
    assert.equal(detectSecretPattern(jwt), "JWT");
    assert.equal(detectSecretPattern("Normal architectural decision: use WAL mode."), null);

    const res = executeToolResult(
      "dashboard_save_entry",
      { scopeKey: "global", key: "oops", body: `token=${ghToken}` },
      { dataDir, boardsHome },
    );
    assert.equal(res.isError, true);
    assert.ok(res.text.includes("GitHub token"), res.text);
    assert.ok(!res.text.includes(ghToken), "error must never echo the secret");

    const okRes = executeToolResult(
      "dashboard_save_entry",
      { scopeKey: "global", key: "safe-note", body: "Always run npm test before push." },
      { dataDir, boardsHome },
    );
    assert.equal(okRes.isError, false);
  }));

test("persistent trace-cache.db serves cached trace docs after memory cache clear", () =>
  withTempDir(async (tmpDir) => {
    const prevHome = process.env.AGY_RECALL_HOME;
    const prevTraceCache = process.env.AGY_RECALL_TRACE_CACHE;
    process.env.AGY_RECALL_HOME = tmpDir;
    delete process.env.AGY_RECALL_TRACE_CACHE;
    try {
      let hasSqlite = false;
      try {
        const mod = await import("node:sqlite");
        hasSqlite = typeof mod.DatabaseSync === "function";
      } catch {
        hasSqlite = false;
      }
      if (!hasSqlite) return;

      const brainDir = path.join(tmpDir, "brain", "22222222-2222-2222-2222-222222222222");
      const logsDir = path.join(brainDir, ".system_generated", "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      const transcriptPath = path.join(logsDir, "transcript.jsonl");
      const lines = [
        JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: new Date().toISOString(),
          content: "<USER_REQUEST>Run build</USER_REQUEST>",
        }),
        JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          content: "Editing file",
          tool_calls: [{ name: "edit_file", arguments: { Path: "/repo/src/app.ts" } }],
        }),
        JSON.stringify({
          step_index: 2,
          type: "GENERIC",
          created_at: new Date().toISOString(),
          content: "Made 1 replacement in /repo/src/app.ts starting at line 1.",
        }),
      ];
      fs.writeFileSync(transcriptPath, `${lines.join("\n")}\n`, "utf8");

      const entry: SessionEntry = {
        client: "app",
        dataDir: tmpDir,
        canonicalId: "app:22222222-2222-2222-2222-222222222222",
        sessionId: "22222222-2222-2222-2222-222222222222",
        shortId: "22222222",
        title: "Trace Test",
        preview: "",
        stepCount: 3,
        updatedMs: Date.now(),
        workspaces: ["/repo"],
        status: "IDLE",
        projectId: "proj-1",
        notFullyIdle: false,
        scopeKey: { kind: "project", projectId: "proj-1" },
        isChild: false,
        parentConversationId: "",
        hasTranscript: true,
        hasSwarm: false,
        paths: {
          brainDir,
          systemDir: path.join(brainDir, ".system_generated"),
          transcriptPath,
          transcriptFullPath: path.join(logsDir, "transcript_full.jsonl"),
          swarmDir: path.join(brainDir, ".system_generated", "swarm"),
          swarmMembersPath: path.join(brainDir, ".system_generated", "swarm", "members.json"),
          swarmBoardPath: path.join(brainDir, ".system_generated", "swarm", "board.jsonl"),
          swarmPlanPath: path.join(brainDir, ".system_generated", "swarm", "plan.json"),
          subagentsDir: path.join(brainDir, ".system_generated", "subagents"),
        },
      };

      const first = extractSessionTraceDoc(entry);
      assert.equal(first.fileEvents.length, 1);
      assert.ok(fs.existsSync(path.join(tmpDir, "trace-cache.db")));

      clearTraceCaches();
      const second = extractSessionTraceDoc(entry);
      assert.equal(second.fileEvents.length, 1);
      assert.equal(second.fileEvents[0]?.resolvedPath, "/repo/src/app.ts");
    } finally {
      if (prevHome === undefined) delete process.env.AGY_RECALL_HOME;
      else process.env.AGY_RECALL_HOME = prevHome;
      if (prevTraceCache === undefined) delete process.env.AGY_RECALL_TRACE_CACHE;
      else process.env.AGY_RECALL_TRACE_CACHE = prevTraceCache;
    }
  }));

test("regex search, unscoped IDE bucket, and dashboard_read_session work without polluting telemetry", () =>
  withTempDir((tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    const sid = "33333333-3333-3333-3333-333333333333";
    const brainDir = path.join(dataDir, "brain", sid);
    const logsDir = path.join(brainDir, ".system_generated", "logs");
    fs.mkdirSync(logsDir, { recursive: true });
    fs.writeFileSync(
      path.join(logsDir, "transcript.jsonl"),
      `${JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: new Date().toISOString(),
        content: "<USER_REQUEST>Investigate error_code_4291</USER_REQUEST>",
      })}\n${JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: new Date().toISOString(),
        content: "Resolved rate-limit retry logic.",
      })}\n`,
      "utf8",
    );

    // Regex search works across uncached session
    const reRes = searchSessionsResult({
      dataDir,
      query: "error_code_\\d{4}",
      regex: true,
      allScopes: true,
    });
    assert.equal(reRes.isError, false);
    assert.ok(reRes.text.includes("33333333"), reRes.text);

    // Unscoped session appears under Unscoped / Legacy IDE with recentSessions
    const dash = executeToolResult("dashboard_get_state", {}, { dataDir, boardsHome });
    const projects = (dash.structuredContent as {
      archive: {
        projects: Array<{
          scopeKey: string;
          label: string;
          sessionCount: number;
          recentSessions: Array<{ sessionId: string }>;
        }>;
      };
    }).archive.projects;
    const unscoped = projects.find((p) => p.scopeKey === "unresolved");
    assert.ok(unscoped, "unresolved sessions must appear in archive.projects");
    assert.equal(unscoped.label, "Unscoped / Legacy IDE");
    assert.equal(unscoped.sessionCount, 1);
    assert.equal(unscoped.recentSessions[0]?.sessionId, sid);

    // Zero-token inspector tool returns digest without logging telemetry
    const inspect = executeToolResult(
      "dashboard_read_session",
      { sessionId: sid, mode: "digest" },
      { dataDir, boardsHome },
    );
    assert.equal(inspect.isError, false);
    const sc = inspect.structuredContent as { text: string; durationMs: number; estTokens: number };
    assert.ok(sc.text.includes("error_code_4291"), sc.text);
    assert.ok(typeof sc.durationMs === "number");
    assert.ok(sc.estTokens > 0);
    assert.equal(readTelemetryEvents(boardsHome, 50).length, 0);
  }));

test("mode='bm25' stems queries with Porter FTS5, supports relaxed OR, and updates incrementally", () =>
  withTempDir(async (tmpDir) => {
    const prevHome = process.env.AGY_RECALL_HOME;
    const prevFts = process.env.AGY_RECALL_FTS;
    process.env.AGY_RECALL_HOME = path.join(tmpDir, "recall-home");
    delete process.env.AGY_RECALL_FTS;
    try {
      let hasSqlite = false;
      try {
        const mod = await import("node:sqlite");
        hasSqlite = typeof mod.DatabaseSync === "function";
      } catch {
        hasSqlite = false;
      }
      if (!hasSqlite) return;

      const dataDir = path.join(tmpDir, "data");
      const sid = "44444444-4444-4444-4444-444444444444";
      const logsDir = path.join(dataDir, "brain", sid, ".system_generated", "logs");
      fs.mkdirSync(logsDir, { recursive: true });
      const transcriptPath = path.join(logsDir, "transcript.jsonl");
      fs.writeFileSync(
        transcriptPath,
        `${JSON.stringify({
          step_index: 0,
          type: "USER_INPUT",
          created_at: new Date().toISOString(),
          content: "<USER_REQUEST>Deploying webhooks caused timeout failures</USER_REQUEST>",
        })}\n${JSON.stringify({
          step_index: 1,
          type: "PLANNER_RESPONSE",
          created_at: new Date().toISOString(),
          content: "Fixed webhook retry timeout configuration.",
        })}\n`,
        "utf8",
      );

      // Porter stemming: "deploy webhook" matches "Deploying webhooks"
      const stemmed = searchSessionsResult({
        dataDir,
        mode: "bm25",
        query: "deploy webhook",
        allScopes: true,
      });
      assert.equal(stemmed.isError, false);
      assert.ok(stemmed.text.includes("44444444"), stemmed.text);
      assert.ok(stemmed.text.includes("BM25 stemmed match"), stemmed.text);

      // Relaxed OR fallback when one term does not exist
      const relaxed = searchSessionsResult({
        dataDir,
        mode: "bm25",
        query: "webhook nonexistentword",
        allScopes: true,
      });
      assert.equal(relaxed.isError, false);
      assert.ok(relaxed.text.includes("44444444"), relaxed.text);
      assert.ok(relaxed.text.includes("BM25 relaxed OR match"), relaxed.text);

      const stats = getFtsIndexStats();
      assert.equal(stats.available, true);
      assert.equal(stats.indexedSessions, 1);
      assert.ok(stats.sizeBytes > 0);
    } finally {
      if (prevHome === undefined) delete process.env.AGY_RECALL_HOME;
      else process.env.AGY_RECALL_HOME = prevHome;
      if (prevFts === undefined) delete process.env.AGY_RECALL_FTS;
      else process.env.AGY_RECALL_FTS = prevFts;
    }
  }));

test("blackboard ttlDays/expiresAt hides expired handoffs and prunes them cleanly", () =>
  withTempDir((tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    fs.mkdirSync(path.join(dataDir, "brain"), { recursive: true });
    const scope = { kind: "global" as const };

    // Create active entry with TTL 7 days
    const activePost = boardPostResult({
      scope,
      key: "active-handoff",
      body: "Continue refactoring auth middleware.",
      ttlDays: 7,
      boardsHome,
    });
    assert.equal(activePost.isError, false);
    assert.ok(activePost.text.includes("Expires:"), activePost.text);

    // Clear TTL with ttlDays: 0
    const parsedActive = parseBoardEntryFile(
      path.join(boardsHome, "boards", "global", "entries", "active-handoff.md"),
      scope,
    )!;
    assert.ok(parsedActive.expiresAt !== undefined);
    const clearedPost = boardPostResult({
      scope,
      key: "active-handoff",
      body: "Permanent rule now.",
      ttlDays: 0,
      expectedRevision: parsedActive.revision,
      boardsHome,
    });
    assert.equal(clearedPost.isError, false);
    const parsedCleared = parseBoardEntryFile(
      path.join(boardsHome, "boards", "global", "entries", "active-handoff.md"),
      scope,
    )!;
    assert.equal(parsedCleared.expiresAt, undefined);

    // Write an already-expired handoff entry directly
    const expiredPath = path.join(boardsHome, "boards", "global", "entries", "old-handoff.md");
    fs.mkdirSync(path.dirname(expiredPath), { recursive: true });
    fs.writeFileSync(
      expiredPath,
      serializeBoardEntry({
        key: "old-handoff",
        title: "Old Handoff",
        body: "Temporary note from last week.",
        updatedAt: Date.now() - 10 * 86_400_000,
        expiresAt: Date.now() - 86_400_000,
      }),
      "utf8",
    );

    // SessionStart snapshot must exclude expired entries
    const snap = renderBoardSnapshotSection(scope, boardsHome);
    assert.equal(snap.entryCount, 1);
    assert.ok(snap.text.includes("active-handoff"));
    assert.ok(!snap.text.includes("old-handoff"));

    // Default board_read hides expired entries; includeExpired=true shows them
    const defaultRead = boardReadResult({ scope, boardsHome });
    assert.ok(defaultRead.text.includes("active-handoff"));
    assert.ok(!defaultRead.text.includes("old-handoff"));
    assert.ok(defaultRead.text.includes("1 expired entry/entries hidden"));

    const allRead = boardReadResult({ scope, includeExpired: true, boardsHome });
    assert.ok(allRead.text.includes("old-handoff"));
    assert.ok(allRead.text.includes("EXPIRED"));

    // Dashboard reports expired count and dashboard_prune_expired removes only expired entries
    const pruneRes = executeToolResult("dashboard_prune_expired", {}, { dataDir, boardsHome });
    assert.equal(pruneRes.isError, false);
    const pruneSc = pruneRes.structuredContent as {
      prunedCount: number;
      state: { totalEntries: number; totalExpiredEntries: number };
    };
    assert.equal(pruneSc.prunedCount, 1);
    assert.equal(pruneSc.state.totalEntries, 1);
    assert.equal(pruneSc.state.totalExpiredEntries, 0);
  }));

test("telemetry summarizes savings for new and legacy events and records rawBytes on search/read hits", () =>
  withTempDir((tmpDir) => {
    const now = Date.now();
    const mkIso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

    // New-style archive event with explicit rawBytes + savedEstTokens
    recordTelemetryEvent(
      {
        ts: mkIso(-2000),
        kind: "tool",
        name: "read_session",
        scope: "session:abcd1234",
        durationMs: 14,
        bytes: 800,
        estTokens: 200,
        rawBytes: 40_000,
        savedEstTokens: 9_800,
        isError: false,
      },
      tmpDir,
    );
    // Legacy SessionStart without savedEstTokens (entryCount > 0 -> fallback credit)
    recordTelemetryEvent(
      {
        ts: mkIso(-1500),
        kind: "hook",
        name: "SessionStart",
        scope: "project/demo",
        durationMs: 9,
        bytes: 400,
        estTokens: 100,
        isError: false,
        boardMode: "inline",
        entryCount: 3,
      },
      tmpDir,
    );
    // Legacy board_read with active payload (>120 bytes)
    recordTelemetryEvent(
      {
        ts: mkIso(-1000),
        kind: "tool",
        name: "board_read",
        scope: "project/demo",
        durationMs: 6,
        bytes: 500,
        estTokens: 125,
        isError: false,
      },
      tmpDir,
    );
    // Old event outside 24h window should count toward total, not today
    recordTelemetryEvent(
      {
        ts: mkIso(-3 * 86_400_000),
        kind: "tool",
        name: "search_sessions",
        scope: "all-scopes",
        durationMs: 18,
        bytes: 400,
        estTokens: 100,
        rawBytes: 8_000,
        savedEstTokens: 1_900,
        isError: false,
      },
      tmpDir,
    );

    const events = readTelemetryEvents(tmpDir, 50);
    const summary = summarizeTelemetry(events, now);
    assert.equal(summary.totalRawBytes, 48_000);
    assert.equal(summary.totalHits, 4);
    assert.equal(summary.todayHits, 3);
    assert.equal(summary.savingsBreakdown.archiveHitCount, 2);
    assert.equal(summary.savingsBreakdown.archiveSentTokens, 300);
    assert.equal(summary.savingsBreakdown.archiveRawBytes, 48_000);
    assert.equal(summary.savingsBreakdown.archiveDistillationTokens, 11_700);
    assert.equal(summary.savingsBreakdown.blackboardHitCount, 2);
    assert.equal(summary.savingsBreakdown.blackboardHitTokens, BLACKBOARD_HIT_SAVED_TOKENS * 2);
    assert.equal(summary.totalSavedEstTokens, 11_700 + BLACKBOARD_HIT_SAVED_TOKENS * 2);
    assert.equal(summary.todaySavedEstTokens, 9_800 + BLACKBOARD_HIT_SAVED_TOKENS * 2);

    // End-to-end: create a large synthetic session transcript and hit it via search_sessions & read_session
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    const sid = "11111111-2222-3333-4444-555555555555";
    const sysDir = path.join(dataDir, "brain", sid, ".system_generated", "logs");
    fs.mkdirSync(sysDir, { recursive: true });
    const filler = "x".repeat(6000);
    const transcriptLines = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: mkIso(-60_000),
        content: `Find the specialtoken123 configuration details. ${filler}`,
      }),
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: mkIso(-50_000),
        content: `Found specialtoken123 in config.json. ${filler}`,
      }),
    ];
    const transcriptPath = path.join(sysDir, "transcript.jsonl");
    fs.writeFileSync(transcriptPath, `${transcriptLines.join("\n")}\n`, "utf8");
    const expectedRawBytes = fs.statSync(transcriptPath).size;
    assert.ok(expectedRawBytes > 10_000);

    const searchRes = executeToolResult(
      "search_sessions",
      { query: "specialtoken123", allScopes: true },
      { dataDir, boardsHome },
    );
    assert.equal(searchRes.isError, false);
    assert.equal(searchRes.rawBytes, expectedRawBytes);

    const readRes = executeToolResult(
      "read_session",
      { sessionId: sid, mode: "digest" },
      { dataDir, boardsHome },
    );
    assert.equal(readRes.isError, false);
    assert.equal(readRes.rawBytes, expectedRawBytes);

    const recorded = readTelemetryEvents(boardsHome, 20);
    assert.equal(recorded.length, 2);
    for (const ev of recorded) {
      assert.equal(ev.rawBytes, expectedRawBytes);
      assert.ok((ev.savedEstTokens ?? 0) > 0);
    }
  }));

test("playbooks miner extracts verified failure->edit->pass candidates, supports dismiss, and lists saved playbooks", () =>
  withTempDir((tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    const sid = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
    const sysDir = path.join(dataDir, "brain", sid, ".system_generated", "logs");
    fs.mkdirSync(sysDir, { recursive: true });
    const now = Date.now();
    const mkIso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

    const transcriptLines = [
      JSON.stringify({
        step_index: 0,
        type: "USER_INPUT",
        created_at: mkIso(-60_000),
        content: "Fix the failing build",
      }),
      // Resolved failure #1: npm test fails (exit 1)
      JSON.stringify({
        step_index: 1,
        type: "PLANNER_RESPONSE",
        created_at: mkIso(-55_000),
        tool_calls: [{ name: "run_command", arguments: { CommandLine: "npm test", Cwd: "/repo" } }],
      }),
      JSON.stringify({
        step_index: 2,
        type: "GENERIC",
        created_at: mkIso(-54_000),
        content: "Command exited with code 1.\nTypeError: missing export foo in src/app.ts",
      }),
      // File edit between failure and passing rerun
      JSON.stringify({
        step_index: 3,
        type: "PLANNER_RESPONSE",
        created_at: mkIso(-50_000),
        tool_calls: [{ name: "edit_file", arguments: { Path: "/repo/src/app.ts", Target: "a", Replacement: "b" } }],
      }),
      JSON.stringify({
        step_index: 4,
        type: "GENERIC",
        created_at: mkIso(-49_000),
        content: "Made 1 replacement in /repo/src/app.ts.",
      }),
      // Passing rerun of npm test (exit 0)
      JSON.stringify({
        step_index: 5,
        type: "PLANNER_RESPONSE",
        created_at: mkIso(-45_000),
        tool_calls: [{ name: "run_command", arguments: { CommandLine: "npm test", Cwd: "/repo" } }],
      }),
      JSON.stringify({
        step_index: 6,
        type: "GENERIC",
        created_at: mkIso(-44_000),
        content: "Command exited with code 0.\nAll tests passed.",
      }),
      // Unresolved failure #2: npm run lint fails with no later passing rerun
      JSON.stringify({
        step_index: 7,
        type: "PLANNER_RESPONSE",
        created_at: mkIso(-40_000),
        tool_calls: [{ name: "run_command", arguments: { CommandLine: "npm run lint", Cwd: "/repo" } }],
      }),
      JSON.stringify({
        step_index: 8,
        type: "GENERIC",
        created_at: mkIso(-39_000),
        content: "Command exited with code 1.\nLint error: unused var bar",
      }),
    ];
    fs.writeFileSync(path.join(sysDir, "transcript.jsonl"), `${transcriptLines.join("\n")}\n`, "utf8");

    const init = executeToolResult("memory_dashboard", {}, { dataDir, boardsHome });
    assert.equal(init.isError, false);
    const sc = init.structuredContent as {
      playbooks: {
        saved: Array<{ key: string }>;
        candidates: Array<{ id: string; suggestedKey: string; invocation: string; editedFiles: string[] }>;
        dismissedCount: number;
      };
    };
    assert.equal(sc.playbooks.saved.length, 0);
    assert.equal(sc.playbooks.candidates.length, 1);
    const cand = sc.playbooks.candidates[0]!;
    assert.equal(cand.invocation, "npm test");
    assert.ok(cand.editedFiles.includes("app.ts"), `expected app.ts in ${JSON.stringify(cand.editedFiles)}`);
    assert.match(cand.suggestedKey, /^playbook-[a-z0-9._-]+$/);

    // Batch dismissing via candidateIds hides all specified candidates and increments dismissedCount
    const dismissed = executeToolResult(
      "dashboard_dismiss_playbook",
      { candidateIds: [cand.id, "extra-batch-id"] },
      { dataDir, boardsHome },
    );
    assert.equal(dismissed.isError, false);
    const dsc = dismissed.structuredContent as {
      state: { playbooks: { candidates: unknown[]; dismissedCount: number } };
    };
    assert.equal(dsc.state.playbooks.candidates.length, 0);
    assert.equal(dsc.state.playbooks.dismissedCount, 2);

    // Saving a playbook-* entry surfaces it in state.playbooks.saved
    const saved = executeToolResult(
      "dashboard_save_entry",
      {
        scopeKey: "global",
        key: cand.suggestedKey,
        title: "Fix npm test export",
        body: "**Trigger:** missing export foo\n\n**Verified fix:** export foo in src/app.ts",
      },
      { dataDir, boardsHome },
    );
    assert.equal(saved.isError, false);
    const ssc = saved.structuredContent as {
      state: { playbooks: { saved: Array<{ key: string }> } };
    };
    assert.equal(ssc.state.playbooks.saved.length, 1);
    assert.equal(ssc.state.playbooks.saved[0]!.key, cand.suggestedKey);
  }));

test("playbooks reports true totalCandidates above cap and dismissAll clears every candidate in one call", () =>
  withTempDir((tmpDir) => {
    const dataDir = path.join(tmpDir, "data");
    const boardsHome = path.join(tmpDir, "boards-home");
    const sid = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
    const sysDir = path.join(dataDir, "brain", sid, ".system_generated", "logs");
    fs.mkdirSync(sysDir, { recursive: true });
    const now = Date.now();
    const mkIso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

    const lines: string[] = [
      JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: mkIso(-90_000), content: "Fix three failures" }),
    ];
    let step = 1;
    for (const cmd of ["cmd1", "cmd2", "cmd3"]) {
      lines.push(
        JSON.stringify({
          step_index: step++,
          type: "PLANNER_RESPONSE",
          created_at: mkIso(-80_000 + step * 1000),
          tool_calls: [{ name: "run_command", arguments: { CommandLine: cmd, Cwd: "/repo" } }],
        }),
        JSON.stringify({
          step_index: step++,
          type: "GENERIC",
          created_at: mkIso(-80_000 + step * 1000),
          content: `Command exited with code 1.\nError in ${cmd}`,
        }),
        JSON.stringify({
          step_index: step++,
          type: "PLANNER_RESPONSE",
          created_at: mkIso(-80_000 + step * 1000),
          tool_calls: [{ name: "run_command", arguments: { CommandLine: cmd, Cwd: "/repo" } }],
        }),
        JSON.stringify({
          step_index: step++,
          type: "GENERIC",
          created_at: mkIso(-80_000 + step * 1000),
          content: `Command exited with code 0.\n${cmd} ok`,
        }),
      );
    }
    fs.writeFileSync(path.join(sysDir, "transcript.jsonl"), `${lines.join("\n")}\n`, "utf8");

    const { entries: catalog } = loadMultiClientCatalog(dataDir);
    const capped = minePlaybookCandidates({
      catalog,
      scopeLabels: new Map(),
      savedPlaybookKeys: new Set(),
      boardsHome,
      maxCandidates: 2,
    });
    assert.equal(capped.candidates.length, 2);
    assert.equal(capped.totalCandidates, 3);

    const dismissedAll = executeToolResult(
      "dashboard_dismiss_playbook",
      { dismissAll: true },
      { dataDir, boardsHome },
    );
    assert.equal(dismissedAll.isError, false);
    const sc = dismissedAll.structuredContent as {
      state: { playbooks: { candidates: unknown[]; totalCandidates: number; dismissedCount: number } };
    };
    assert.equal(sc.state.playbooks.candidates.length, 0);
    assert.equal(sc.state.playbooks.totalCandidates, 0);
    assert.equal(sc.state.playbooks.dismissedCount, 3);
  }));
