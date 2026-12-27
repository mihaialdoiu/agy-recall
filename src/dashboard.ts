import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isBoardEntryExpired, loadBoardEntries } from "./board.js";
import { getFtsIndexStats, type FtsIndexStats } from "./fts-index.js";
import { minePlaybookCandidates, type PlaybookCandidate } from "./playbooks.js";
import {
  formatScopeKey,
  getNodeSqliteCtor,
  normalizeCanonicalPath,
  parseExplicitScopeKey,
  resolveBoardsHome,
  scopeKeyToBoardDir,
} from "./scope.js";
import { INLINE_BOARD_BYTE_CAP } from "./snapshot.js";
import {
  formatWorkspaceLabel,
  loadMultiClientCatalog,
  resolveConversationContext,
} from "./store.js";
import {
  estimateTokens,
  readTelemetryEvents,
  summarizeTelemetry,
  type TelemetryEvent,
  type TelemetrySummary,
} from "./telemetry.js";
import type { BoardSourceRef, ScopeKey } from "./types.js";

export const DASHBOARD_RESOURCE_URI = "ui://agy-recall/dashboard.html";
export const DASHBOARD_MIME_TYPE = "text/html;profile=mcp-app";

const RG_CANDIDATES =
  process.platform === "win32"
    ? ["rg", "rg.exe"]
    : ["rg", "/usr/bin/rg", "/usr/local/bin/rg", "/opt/homebrew/bin/rg"];

let cachedRgAvailable: boolean | null = null;

function probeRgAvailable(): boolean {
  if (cachedRgAvailable !== null) return cachedRgAvailable;
  for (const bin of RG_CANDIDATES) {
    try {
      execFileSync(bin, ["--version"], {
        timeout: 1500,
        stdio: ["ignore", "ignore", "ignore"],
      });
      cachedRgAvailable = true;
      return true;
    } catch {
      // Try next candidate
    }
  }
  cachedRgAvailable = false;
  return false;
}

export interface ToolSchemaInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface DashboardBoardEntry {
  key: string;
  title: string;
  body: string;
  revision: string;
  updatedAt: number;
  expiresAt?: number;
  isExpired: boolean;
  bytes: number;
  estTokens: number;
  source?: BoardSourceRef;
  filePath: string;
  scopeKey: string;
  scopeLabel: string;
}

export interface DashboardBoardSummary {
  scopeKey: string;
  label: string;
  dirName: string;
  editable: boolean;
  entryCount: number;
  expiredCount: number;
  totalBytes: number;
  estTokens: number;
  snapshotMode: "empty" | "inline" | "index";
  entries: DashboardBoardEntry[];
}

const TRIVIAL_PARENT_NAMES = new Set([
  "",
  "users",
  "home",
  "projects",
  "repos",
  "workspace",
  "workspaces",
  "code",
  "src",
  "dev",
  "gitlab",
  "github",
]);

function getScopeLabelsPath(boardsHome = ""): string {
  return path.join(resolveBoardsHome(boardsHome), "scope-labels.json");
}

export function loadScopeLabels(boardsHome = ""): Record<string, string> {
  const filePath = getScopeLabelsPath(boardsHome);
  try {
    if (!fs.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) {
        out[k] = v.trim().slice(0, 80);
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveScopeLabel(scopeKey: string, label: string, boardsHome = ""): Record<string, string> {
  const filePath = getScopeLabelsPath(boardsHome);
  const dir = path.dirname(filePath);
  const labels = loadScopeLabels(boardsHome);
  const cleaned = String(label || "").trim().slice(0, 80);
  if (cleaned) {
    labels[scopeKey] = cleaned;
  } else {
    delete labels[scopeKey];
  }

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.scope-labels.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(labels, null, 2)}\n`, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup error
    }
    throw err;
  }
  return labels;
}

export function computeCommonWorkspaceParentLabel(workspaces: string[]): string {
  const normSet = new Set<string>();
  for (const w of workspaces) {
    const norm = normalizeCanonicalPath(w);
    if (norm) normSet.add(norm);
  }
  const unique = [...normSet];
  if (unique.length < 2) return "";

  const homeNorm = normalizeCanonicalPath(os.homedir());
  const homeLow = homeNorm.toLowerCase();
  const parentCounts = new Map<string, number>();

  for (const ws of unique) {
    const parent = path.posix.dirname(ws);
    if (!parent || parent === ws) continue;
    const nonEmptyCount = parent.split("/").filter(Boolean).length;
    if (nonEmptyCount < 2) continue;
    if (parent === homeNorm || parent.toLowerCase() === homeLow) continue;
    const baseLow = path.posix.basename(parent).toLowerCase();
    if (TRIVIAL_PARENT_NAMES.has(baseLow) || baseLow.includes(".")) continue;
    parentCounts.set(parent, (parentCounts.get(parent) || 0) + 1);
  }

  let bestParent = "";
  let bestCount = 0;
  for (const [parent, count] of parentCounts.entries()) {
    if (count > bestCount) {
      bestParent = parent;
      bestCount = count;
    }
  }

  if (bestCount >= 2 && bestCount * 2 >= unique.length) {
    return path.posix.basename(bestParent);
  }
  return "";
}

export interface DashboardSessionPreview {
  sessionId: string;
  shortId: string;
  title: string;
  updatedMs: number;
  client: string;
  stepCount: number;
}

export interface DashboardProjectArchive {
  label: string;
  scopeKey: string;
  sessionCount: number;
  latestUpdatedMs: number;
  workspaces: string[];
  hasCustomLabel: boolean;
  recentSessions: DashboardSessionPreview[];
}

export interface DashboardBaselineTokens {
  rulesBytes: number;
  rulesEstTokens: number;
  eagerTools: string[];
  lazyTools: string[];
  eagerSchemaBytes: number;
  eagerSchemaEstTokens: number;
  lazySchemaBytes: number;
  lazySavedEstTokens: number;
  inlineBoardCapBytes: number;
  inlineBoardCapEstTokens: number;
  totalFixedEstTokens: number;
}

export interface DashboardState {
  generatedAt: string;
  boardsHome: string;
  currentScope: string;
  inlineBoardCapBytes: number;
  totalEntries: number;
  totalExpiredEntries: number;
  boards: DashboardBoardSummary[];
  playbooks: {
    saved: DashboardBoardEntry[];
    candidates: PlaybookCandidate[];
    totalCandidates: number;
    dismissedCount: number;
  };
  archive: {
    totalSessions: number;
    clientCounts: Record<string, number>;
    coverageLabel: string;
    projects: DashboardProjectArchive[];
  };
  backends: {
    nodeVersion: string;
    sqliteBackend: string;
    rgAvailable: boolean;
    ftsIndex: FtsIndexStats;
  };
  baselineTokens: DashboardBaselineTokens;
  telemetry: TelemetrySummary & { recentEvents: TelemetryEvent[] };
}

function getModuleDir(): string {
  return path.dirname(fileURLToPath(import.meta.url));
}

export function loadDashboardHtml(): string {
  const overridePath = (process.env.AGY_RECALL_DASHBOARD_HTML || process.env.AGY_MEMORY_DASHBOARD_HTML || "").trim();
  if (overridePath && fs.existsSync(overridePath)) {
    return fs.readFileSync(overridePath, "utf8");
  }
  const bundledPath = path.resolve(getModuleDir(), "dashboard.html");
  if (fs.existsSync(bundledPath)) {
    return fs.readFileSync(bundledPath, "utf8");
  }
  throw new Error(`Dashboard HTML not found at ${bundledPath}. Run \`npm run build\` first.`);
}

function computeSnapshotMode(entryCount: number, totalBytes: number): "empty" | "inline" | "index" {
  if (entryCount === 0) return "empty";
  return totalBytes <= INLINE_BOARD_BYTE_CAP ? "inline" : "index";
}

function isModelVisible(tool: ToolSchemaInfo): boolean {
  const uiMeta = tool._meta?.ui;
  if (!uiMeta || typeof uiMeta !== "object" || Array.isArray(uiMeta)) return true;
  const vis = (uiMeta as Record<string, unknown>).visibility;
  if (!Array.isArray(vis) || vis.length === 0) return true;
  return vis.includes("model");
}

function computeBaselineTokens(pluginRoot: string, toolDefs: ToolSchemaInfo[]): DashboardBaselineTokens {
  let rulesBytes = 0;
  try {
    const rulesPath = path.join(pluginRoot, "rules", "AGENTS.md");
    if (fs.existsSync(rulesPath)) {
      rulesBytes = fs.statSync(rulesPath).size;
    }
  } catch {
    rulesBytes = 0;
  }

  let toolEagerConfig: Record<string, { eager?: boolean }> = {};
  try {
    const mcpCfgPath = path.join(pluginRoot, "mcp_config.json");
    if (fs.existsSync(mcpCfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(mcpCfgPath, "utf8")) as {
        mcpServers?: { memory?: { tools?: Record<string, { eager?: boolean }> } };
      };
      if (cfg?.mcpServers?.memory?.tools && typeof cfg.mcpServers.memory.tools === "object") {
        toolEagerConfig = cfg.mcpServers.memory.tools;
      }
    }
  } catch {
    toolEagerConfig = {};
  }

  const eagerTools: string[] = [];
  const lazyTools: string[] = [];
  let eagerSchemaBytes = 0;
  let lazySchemaBytes = 0;

  for (const tool of toolDefs) {
    if (!isModelVisible(tool)) continue;
    const schemaBytes = Buffer.byteLength(
      JSON.stringify({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
      }),
      "utf8",
    );
    const isLazy = toolEagerConfig[tool.name]?.eager === false;
    if (isLazy) {
      lazyTools.push(tool.name);
      lazySchemaBytes += schemaBytes;
    } else {
      eagerTools.push(tool.name);
      eagerSchemaBytes += schemaBytes;
    }
  }

  const rulesEstTokens = estimateTokens(rulesBytes);
  const eagerSchemaEstTokens = estimateTokens(eagerSchemaBytes);
  const lazySavedEstTokens = estimateTokens(lazySchemaBytes);

  return {
    rulesBytes,
    rulesEstTokens,
    eagerTools,
    lazyTools,
    eagerSchemaBytes,
    eagerSchemaEstTokens,
    lazySchemaBytes,
    lazySavedEstTokens,
    inlineBoardCapBytes: INLINE_BOARD_BYTE_CAP,
    inlineBoardCapEstTokens: estimateTokens(INLINE_BOARD_BYTE_CAP),
    totalFixedEstTokens: rulesEstTokens + eagerSchemaEstTokens,
  };
}

function buildScopeLabel(
  scope: ScopeKey,
  workspaces: string[],
  customLabels: Record<string, string>,
): string {
  const sk = formatScopeKey(scope);
  const custom = customLabels[sk];
  if (custom && custom.trim()) return custom.trim();
  if (scope.kind === "global") return "Global";
  const commonParent = computeCommonWorkspaceParentLabel(workspaces);
  if (commonParent) return commonParent;
  const ws = workspaces.find(Boolean);
  if (ws) {
    const label = formatWorkspaceLabel(ws);
    if (label) return label;
  }
  if (scope.kind === "project") return scope.projectId.slice(0, 8);
  if (scope.kind === "cli_repo") {
    return path.posix.basename(path.posix.dirname(scope.commonGitDir)) || "repo";
  }
  if (scope.kind === "cli_workspace") {
    return path.posix.basename(scope.root) || "workspace";
  }
  return "Unknown";
}

export function collectDashboardState(
  opts: {
    conversationId?: string;
    dataDir?: string;
    boardsHome?: string;
  } = {},
  toolDefs: ToolSchemaInfo[] = [],
): DashboardState {
  const boardsHome = resolveBoardsHome(opts.boardsHome || "");
  const customLabels = loadScopeLabels(boardsHome);
  const { entries: catalog, clientCounts, coverageLabel } = loadMultiClientCatalog(opts.dataDir || "");
  const pluginRoot = path.resolve(getModuleDir(), "..");

  let currentScopeObj: ScopeKey | null = null;
  let currentScope = "";
  if (opts.conversationId && opts.conversationId.trim()) {
    const ctx = resolveConversationContext({
      conversationId: opts.conversationId.trim(),
      overrideDataDir: opts.dataDir || "",
      catalog,
    });
    if (ctx.scopeKey.kind !== "unresolved") {
      currentScopeObj = ctx.scopeKey;
      currentScope = formatScopeKey(ctx.scopeKey);
    }
  }

  // Group archive sessions by scope, accumulating all unique workspaces & recent sessions
  const projectBuckets = new Map<
    string,
    {
      scope: ScopeKey;
      workspaces: Set<string>;
      sessionCount: number;
      latestUpdatedMs: number;
      sessions: DashboardSessionPreview[];
    }
  >();
  const unresolvedBucket: {
    sessionCount: number;
    latestUpdatedMs: number;
    sessions: DashboardSessionPreview[];
  } = {
    sessionCount: 0,
    latestUpdatedMs: 0,
    sessions: [],
  };
  const dirToScope = new Map<string, { scope: ScopeKey; scopeKey: string; label: string }>();

  const registerScope = (scope: ScopeKey, label: string): void => {
    if (scope.kind === "unresolved") return;
    const keyStr = formatScopeKey(scope);
    const dirName = path.basename(scopeKeyToBoardDir(scope, boardsHome));
    dirToScope.set(dirName, { scope, scopeKey: keyStr, label });
  };

  registerScope({ kind: "global" }, "Global");

  for (const s of catalog) {
    const preview: DashboardSessionPreview = {
      sessionId: s.sessionId,
      shortId: s.shortId,
      title: s.title || "(untitled)",
      updatedMs: s.updatedMs,
      client: s.client,
      stepCount: s.stepCount,
    };
    if (s.scopeKey.kind === "unresolved") {
      unresolvedBucket.sessionCount += 1;
      if (s.updatedMs > unresolvedBucket.latestUpdatedMs) unresolvedBucket.latestUpdatedMs = s.updatedMs;
      unresolvedBucket.sessions.push(preview);
      continue;
    }
    const sk = formatScopeKey(s.scopeKey);
    let existing = projectBuckets.get(sk);
    if (!existing) {
      existing = {
        scope: s.scopeKey,
        workspaces: new Set<string>(),
        sessionCount: 0,
        latestUpdatedMs: 0,
        sessions: [],
      };
      projectBuckets.set(sk, existing);
    }
    existing.sessionCount += 1;
    if (s.updatedMs > existing.latestUpdatedMs) existing.latestUpdatedMs = s.updatedMs;
    existing.sessions.push(preview);
    for (const w of s.workspaces) {
      if (w) existing.workspaces.add(w);
    }
  }

  const projects: DashboardProjectArchive[] = [];
  for (const [scopeKey, info] of projectBuckets.entries()) {
    const wsList = [...info.workspaces];
    const label = buildScopeLabel(info.scope, wsList, customLabels);
    registerScope(info.scope, label);
    const folderNames: string[] = [];
    for (const w of wsList) {
      const fn = formatWorkspaceLabel(w);
      if (fn && !folderNames.includes(fn)) folderNames.push(fn);
    }
    const recentSessions = [...info.sessions]
      .sort((a, b) => b.updatedMs - a.updatedMs)
      .slice(0, 8);
    projects.push({
      label,
      scopeKey,
      sessionCount: info.sessionCount,
      latestUpdatedMs: info.latestUpdatedMs,
      workspaces: folderNames,
      hasCustomLabel: Boolean(customLabels[scopeKey]),
      recentSessions,
    });
  }
  projects.sort((a, b) => b.latestUpdatedMs - a.latestUpdatedMs);
  const topProjects = projects.slice(0, 20);

  if (unresolvedBucket.sessionCount > 0) {
    topProjects.push({
      label: "Unscoped / Legacy IDE",
      scopeKey: "unresolved",
      sessionCount: unresolvedBucket.sessionCount,
      latestUpdatedMs: unresolvedBucket.latestUpdatedMs,
      workspaces: [],
      hasCustomLabel: false,
      recentSessions: [...unresolvedBucket.sessions]
        .sort((a, b) => b.updatedMs - a.updatedMs)
        .slice(0, 8),
    });
  }

  if (currentScopeObj) {
    const currentBucket = projectBuckets.get(currentScope);
    const currentWsList = currentBucket ? [...currentBucket.workspaces] : [];
    registerScope(currentScopeObj, buildScopeLabel(currentScopeObj, currentWsList, customLabels));
  }

  // Collect boards from disk + always include global and currentScope
  const boards: DashboardBoardSummary[] = [];
  const seenDirs = new Set<string>();
  const boardsRoot = path.join(boardsHome, "boards");

  const addBoardForScope = (scope: ScopeKey, label: string): void => {
    if (scope.kind === "unresolved") return;
    const boardDir = scopeKeyToBoardDir(scope, boardsHome);
    const dirName = path.basename(boardDir);
    if (seenDirs.has(dirName)) return;
    seenDirs.add(dirName);

    const now = Date.now();
    const scopeKey = formatScopeKey(scope);
    const rawEntries = loadBoardEntries(scope, boardsHome);
    const mappedEntries: DashboardBoardEntry[] = rawEntries.map((e) => {
      const bytes = Buffer.byteLength(e.body, "utf8");
      const isExpired = isBoardEntryExpired(e, now);
      return {
        key: e.key,
        title: e.title,
        body: e.body,
        revision: e.revision,
        updatedAt: e.updatedAt,
        ...(e.expiresAt !== undefined ? { expiresAt: e.expiresAt } : {}),
        isExpired,
        bytes,
        estTokens: estimateTokens(bytes),
        ...(e.source ? { source: e.source } : {}),
        filePath: e.filePath,
        scopeKey,
        scopeLabel: label,
      };
    });
    const activeEntries = mappedEntries.filter((e) => !e.isExpired);
    const expiredCount = mappedEntries.length - activeEntries.length;
    const totalBytes = activeEntries.reduce((acc, e) => acc + e.bytes, 0);
    boards.push({
      scopeKey,
      label,
      dirName,
      editable: parseExplicitScopeKey(scopeKey) !== null,
      entryCount: mappedEntries.length,
      expiredCount,
      totalBytes,
      estTokens: estimateTokens(totalBytes),
      snapshotMode: computeSnapshotMode(activeEntries.length, totalBytes),
      entries: mappedEntries,
    });
  };

  addBoardForScope({ kind: "global" }, "Global");
  if (currentScopeObj && currentScopeObj.kind !== "global") {
    const known = dirToScope.get(path.basename(scopeKeyToBoardDir(currentScopeObj, boardsHome)));
    addBoardForScope(currentScopeObj, known?.label || buildScopeLabel(currentScopeObj, [], customLabels));
  }

  try {
    if (fs.existsSync(boardsRoot)) {
      const dirNames = fs.readdirSync(boardsRoot).sort();
      for (const dirName of dirNames) {
        if (seenDirs.has(dirName) || dirName.startsWith(".")) continue;
        const fullDir = path.join(boardsRoot, dirName);
        try {
          if (!fs.statSync(fullDir).isDirectory()) continue;
        } catch {
          continue;
        }
        const mapped = dirToScope.get(dirName);
        if (mapped) {
          addBoardForScope(mapped.scope, mapped.label);
        }
      }
    }
  } catch {
    // Ignore unreadable boards directory
  }

  // Sort: Global first, currentScope second, then by entryCount desc, then label asc
  boards.sort((a, b) => {
    if (a.scopeKey === "global") return -1;
    if (b.scopeKey === "global") return 1;
    if (currentScope && a.scopeKey === currentScope) return -1;
    if (currentScope && b.scopeKey === currentScope) return 1;
    if (b.entryCount !== a.entryCount) return b.entryCount - a.entryCount;
    return a.label.localeCompare(b.label);
  });

  const totalEntries = boards.reduce((acc, b) => acc + b.entryCount, 0);
  const totalExpiredEntries = boards.reduce((acc, b) => acc + b.expiredCount, 0);
  const events = readTelemetryEvents(boardsHome, 500);
  const summary = summarizeTelemetry(events);

  const savedPlaybooks: DashboardBoardEntry[] = [];
  const scopeLabelMap = new Map<string, string>();
  scopeLabelMap.set("global", "Global");
  for (const p of projects) {
    scopeLabelMap.set(p.scopeKey, p.label);
  }
  for (const b of boards) {
    if (!scopeLabelMap.has(b.scopeKey)) scopeLabelMap.set(b.scopeKey, b.label);
    for (const e of b.entries) {
      if (!e.isExpired && e.key.startsWith("playbook-")) {
        savedPlaybooks.push(e);
      }
    }
  }
  const savedPlaybookKeys = new Set(savedPlaybooks.map((e) => e.key));
  const { candidates: playbookCandidates, totalCandidates, dismissedCount } = minePlaybookCandidates({
    catalog,
    scopeLabels: scopeLabelMap,
    savedPlaybookKeys,
    boardsHome,
  });

  return {
    generatedAt: new Date().toISOString(),
    boardsHome,
    currentScope,
    inlineBoardCapBytes: INLINE_BOARD_BYTE_CAP,
    totalEntries,
    totalExpiredEntries,
    boards,
    playbooks: {
      saved: savedPlaybooks,
      candidates: playbookCandidates,
      totalCandidates,
      dismissedCount,
    },
    archive: {
      totalSessions: catalog.length,
      clientCounts,
      coverageLabel,
      projects: topProjects,
    },
    backends: {
      nodeVersion: process.version,
      sqliteBackend: getNodeSqliteCtor() ? "node:sqlite" : "sqlite3 / fallback",
      rgAvailable: probeRgAvailable(),
      ftsIndex: getFtsIndexStats(boardsHome),
    },
    baselineTokens: computeBaselineTokens(pluginRoot, toolDefs),
    telemetry: {
      ...summary,
      recentEvents: [...events].reverse().slice(0, 80),
    },
  };
}
