#!/usr/bin/env node
// agy-recall MCP Stdio Server & CLI (bundled zero-dependency ESM)


// src/board.ts
import crypto2 from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";

// src/scope.ts
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
var DEFAULT_PROJECT_SENTINELS = /* @__PURE__ */ new Set(["default-cli-project"]);
var CONVERSATION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{7,127}$/;
var PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:@/-]{0,127}$/;
var MAX_TRAJECTORY_BLOB_BYTES = 2 * 1024 * 1024;
var DEFAULT_BUSY_TIMEOUT_MS = 1e3;
var SQLITE_CANDIDATES = process.platform === "win32" ? ["sqlite3", "sqlite3.exe"] : ["sqlite3", "/usr/bin/sqlite3", "/usr/local/bin/sqlite3", "/opt/homebrew/bin/sqlite3"];
var PYTHON_INVOCATIONS = process.platform === "win32" ? [
  { bin: "python", prefixArgs: [] },
  { bin: "python3", prefixArgs: [] },
  { bin: "py", prefixArgs: ["-3"] }
] : [
  { bin: "python3", prefixArgs: [] },
  { bin: "/usr/bin/python3", prefixArgs: [] },
  { bin: "python", prefixArgs: [] }
];
var cachedNodeSqliteCtor;
function getNodeSqliteCtor() {
  if (cachedNodeSqliteCtor !== void 0) return cachedNodeSqliteCtor;
  try {
    const req = createRequire(import.meta.url);
    const mod = req("node:sqlite");
    cachedNodeSqliteCtor = typeof mod?.DatabaseSync === "function" ? mod.DatabaseSync : null;
  } catch {
    cachedNodeSqliteCtor = null;
  }
  return cachedNodeSqliteCtor;
}
function getBusyTimeoutMs() {
  const raw = Number(process.env.AGY_RECALL_SQLITE_TIMEOUT_MS || process.env.AGY_MEMORY_SQLITE_TIMEOUT_MS);
  if (Number.isFinite(raw) && raw >= 50 && raw <= 3e4) {
    return Math.floor(raw);
  }
  return DEFAULT_BUSY_TIMEOUT_MS;
}
function getGeminiHome() {
  const envHome = (process.env.GEMINI_HOME || "").trim();
  if (envHome) return path.resolve(envHome);
  return path.join(os.homedir(), ".gemini");
}
function resolveBoardsHome(overrideHome = "") {
  if (overrideHome && overrideHome.trim()) return path.resolve(overrideHome.trim());
  const envHome = (process.env.AGY_RECALL_HOME || process.env.AGY_MEMORY_HOME || "").trim();
  if (envHome) return path.resolve(envHome);
  return path.join(getGeminiHome(), "agy-recall");
}
function classifyClientDir(dirPath) {
  const base = path.basename(path.resolve(dirPath)).toLowerCase();
  if (base === "antigravity") return "app";
  if (base === "antigravity-cli") return "cli";
  if (base === "antigravity-ide") return "ide";
  return "custom";
}
function discoverClientDataDirs(overrideDir = "") {
  const explicit = (overrideDir || "").trim() || (process.env.AGY_RECALL_DATA_DIR || process.env.AGY_MEMORY_DATA_DIR || process.env.AGY_APP_DATA_DIR || "").trim();
  if (explicit) {
    const resolved = path.isAbsolute(explicit) ? path.resolve(explicit) : path.join(getGeminiHome(), explicit);
    return [{ client: classifyClientDir(resolved), dataDir: resolved }];
  }
  const geminiHome = getGeminiHome();
  const candidates = [
    { client: "app", dataDir: path.join(geminiHome, "antigravity") },
    { client: "cli", dataDir: path.join(geminiHome, "antigravity-cli") },
    { client: "ide", dataDir: path.join(geminiHome, "antigravity-ide") }
  ];
  const existing = candidates.filter((c) => fs.existsSync(c.dataDir));
  if (existing.length > 0) return existing;
  return [candidates[1]];
}
function normalizeCanonicalPath(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) return "";
  let candidate = trimmed;
  if (candidate.startsWith("file://")) {
    try {
      candidate = decodeURIComponent(candidate.replace(/^file:\/\//i, ""));
      if (/^\/[a-zA-Z]:\//.test(candidate)) candidate = candidate.slice(1);
    } catch {
      candidate = candidate.replace(/^file:\/\//i, "");
    }
  }
  try {
    if (fs.existsSync(candidate)) {
      candidate = typeof fs.realpathSync.native === "function" ? fs.realpathSync.native(candidate) : fs.realpathSync(candidate);
    }
  } catch {
  }
  let slash = candidate.replace(/\\/g, "/");
  if (/^[A-Z]:\//.test(slash)) {
    slash = `${slash[0].toLowerCase()}${slash.slice(1)}`;
  }
  while (slash.length > 1 && slash.endsWith("/") && !/^[a-zA-Z]:\/$/.test(slash)) {
    slash = slash.slice(0, -1);
  }
  return slash;
}
function isTempDirectory(rawPath) {
  const p = normalizeCanonicalPath(rawPath).toLowerCase();
  if (!p) return false;
  if (p === "/tmp" || p.startsWith("/tmp/") || p === "/private/tmp" || p.startsWith("/private/tmp/")) {
    return true;
  }
  if (p === "/var/tmp" || p.startsWith("/var/tmp/") || p.includes("/appdata/local/temp/")) {
    return true;
  }
  return false;
}
function resolveGitCommonDir(startDir) {
  const start = normalizeCanonicalPath(startDir);
  if (!start) return "";
  let cur = start;
  try {
    if (fs.existsSync(cur) && fs.statSync(cur).isFile()) {
      cur = path.dirname(cur);
    }
  } catch {
    return "";
  }
  for (let depth = 0; depth < 32; depth += 1) {
    const dotGit = path.join(cur, ".git");
    try {
      const st = fs.lstatSync(dotGit);
      if (st.isDirectory()) {
        if (fs.existsSync(path.join(dotGit, "HEAD"))) {
          return normalizeCanonicalPath(dotGit);
        }
      } else if (st.isFile()) {
        const content = fs.readFileSync(dotGit, "utf8");
        const m = /^gitdir:\s*(.+)$/im.exec(content);
        if (!m?.[1]) return "";
        const gitDir = path.resolve(cur, m[1].trim());
        const commonFile = path.join(gitDir, "commondir");
        if (fs.existsSync(commonFile)) {
          const relCommon = fs.readFileSync(commonFile, "utf8").trim();
          if (relCommon) {
            return normalizeCanonicalPath(path.resolve(gitDir, relCommon));
          }
        }
        return normalizeCanonicalPath(gitDir);
      }
    } catch {
    }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return "";
}
function isValidConversationId(id) {
  return CONVERSATION_ID_RE.test(String(id || "").trim());
}
function isValidProjectId(id) {
  const trimmed = String(id || "").trim();
  if (!trimmed || trimmed.length > 128) return false;
  if (trimmed.includes("..") || trimmed.includes("\\")) return false;
  return PROJECT_ID_RE.test(trimmed);
}
function decodeTrajectoryMetadata(blob) {
  if (!blob || blob.byteLength === 0 || blob.byteLength > MAX_TRAJECTORY_BLOB_BYTES) {
    return null;
  }
  let pos = 0;
  const len = blob.byteLength;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let foundProjectId = null;
  const workspaces = [];
  const readVarint = () => {
    let value = 0n;
    let shift = 0n;
    for (let count = 0; count < 10; count += 1) {
      if (pos >= len) return null;
      const b = blob[pos];
      pos += 1;
      if (count === 9 && b > 1) return null;
      value |= BigInt(b & 127) << shift;
      if ((b & 128) === 0) return value;
      shift += 7n;
    }
    return null;
  };
  while (pos < len) {
    const tag = readVarint();
    if (tag === null || tag <= 0n) return null;
    const wireType = Number(tag & 7n);
    const fieldNumber = tag >> 3n;
    if (fieldNumber <= 0n) return null;
    if (wireType === 0) {
      if (readVarint() === null) return null;
    } else if (wireType === 1) {
      if (pos + 8 > len) return null;
      pos += 8;
    } else if (wireType === 2) {
      const byteLenBig = readVarint();
      if (byteLenBig === null || byteLenBig < 0n || byteLenBig > BigInt(len - pos)) return null;
      const byteLen = Number(byteLenBig);
      const slice = blob.subarray(pos, pos + byteLen);
      pos += byteLen;
      if (fieldNumber === 7n) {
        try {
          const uri = decoder.decode(slice).trim();
          const norm = normalizeCanonicalPath(uri);
          if (norm && !workspaces.includes(norm)) workspaces.push(norm);
        } catch {
          return null;
        }
      } else if (fieldNumber === 18n) {
        let decoded;
        try {
          decoded = decoder.decode(slice).trim();
        } catch {
          return null;
        }
        if (!isValidProjectId(decoded)) return null;
        if (foundProjectId !== null && foundProjectId !== decoded) return null;
        foundProjectId = decoded;
      }
    } else if (wireType === 5) {
      if (pos + 4 > len) return null;
      pos += 4;
    } else {
      return null;
    }
  }
  return { projectId: foundProjectId, workspaces };
}
function readConversationDbMeta(dataDir, conversationId, timeoutMs = getBusyTimeoutMs()) {
  const cid = String(conversationId || "").trim();
  if (!isValidConversationId(cid)) {
    return { projectId: null, workspaces: [], error: "invalid conversationId" };
  }
  const dbPath = path.join(path.resolve(dataDir), "conversations", `${cid}.db`);
  if (!fs.existsSync(dbPath)) {
    return { projectId: null, workspaces: [] };
  }
  const DatabaseSync = getNodeSqliteCtor();
  if (DatabaseSync) {
    let db = null;
    try {
      db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
      if (typeof db.exec === "function") {
        db.exec(`PRAGMA busy_timeout = ${timeoutMs};`);
      }
      const rows = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main' LIMIT 1").all();
      const raw = rows[0]?.data;
      if (raw instanceof Uint8Array) {
        const meta = decodeTrajectoryMetadata(raw);
        return meta ? meta : { projectId: null, workspaces: [], error: "invalid trajectory blob" };
      }
      return { projectId: null, workspaces: [] };
    } catch (err) {
      return { projectId: null, workspaces: [], error: err instanceof Error ? err.message : String(err) };
    } finally {
      try {
        db?.close();
      } catch {
      }
    }
  }
  for (const sqliteBin of SQLITE_CANDIDATES) {
    try {
      const stdout = execFileSync(
        sqliteBin,
        [
          "-cmd",
          `.timeout ${timeoutMs}`,
          "-readonly",
          "-json",
          dbPath,
          "SELECT hex(data) AS hexdata FROM trajectory_metadata_blob WHERE id = 'main' LIMIT 1;"
        ],
        {
          encoding: "utf8",
          timeout: Math.max(2e3, timeoutMs + 1500),
          maxBuffer: 4 * 1024 * 1024,
          stdio: ["ignore", "pipe", "pipe"]
        }
      );
      const trimmed = String(stdout || "").trim();
      if (!trimmed) return { projectId: null, workspaces: [] };
      const rows = JSON.parse(trimmed);
      const hex = typeof rows[0]?.hexdata === "string" ? rows[0].hexdata : "";
      if (!hex) return { projectId: null, workspaces: [] };
      const meta = decodeTrajectoryMetadata(Buffer.from(hex, "hex"));
      return meta ? meta : { projectId: null, workspaces: [], error: "invalid trajectory blob" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ENOENT/i.test(msg)) continue;
      return { projectId: null, workspaces: [], error: msg };
    }
  }
  const pyScript = `
import json, pathlib, sqlite3, sys
uri = pathlib.Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
con = sqlite3.connect(uri, uri=True, timeout=float(sys.argv[2]) / 1000.0)
try:
  row = con.execute("SELECT data FROM trajectory_metadata_blob WHERE id = 'main' LIMIT 1").fetchone()
  print(json.dumps({"hex": row[0].hex() if row and isinstance(row[0], (bytes, bytearray)) else ""}))
finally:
  con.close()
`;
  for (const inv of PYTHON_INVOCATIONS) {
    try {
      const stdout = execFileSync(inv.bin, [...inv.prefixArgs, "-c", pyScript, dbPath, String(timeoutMs)], {
        encoding: "utf8",
        timeout: Math.max(2500, timeoutMs + 1500),
        maxBuffer: 4 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"]
      });
      const parsed = JSON.parse(stdout);
      if (!parsed.hex) return { projectId: null, workspaces: [] };
      const meta = decodeTrajectoryMetadata(Buffer.from(parsed.hex, "hex"));
      return meta ? meta : { projectId: null, workspaces: [], error: "invalid trajectory blob" };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/ENOENT/i.test(msg)) continue;
      return { projectId: null, workspaces: [], error: msg };
    }
  }
  return { projectId: null, workspaces: [], error: "no sqlite reader available" };
}
function pickPrimaryWorkspaceRoot(workspaces) {
  const candidates = [];
  for (const w of workspaces) {
    const norm = normalizeCanonicalPath(w);
    if (norm && !candidates.includes(norm)) candidates.push(norm);
  }
  if (candidates.length === 0) return "";
  const nonTemp = candidates.find((c) => !isTempDirectory(c));
  return nonTemp || candidates[0];
}
function resolveScopeKey(input) {
  const rawPid = String(input.projectId ?? "").trim();
  if (!rawPid) {
    return { kind: "unresolved", reason: "missing project_id" };
  }
  if (!isValidProjectId(rawPid)) {
    return { kind: "unresolved", reason: "invalid project_id" };
  }
  if (!DEFAULT_PROJECT_SENTINELS.has(rawPid)) {
    return { kind: "project", projectId: rawPid };
  }
  const root = pickPrimaryWorkspaceRoot(input.workspaces || []);
  if (!root) {
    return { kind: "unresolved", reason: "default-cli-project without workspace" };
  }
  const commonGitDir = resolveGitCommonDir(root);
  if (commonGitDir) {
    return { kind: "cli_repo", commonGitDir };
  }
  return { kind: "cli_workspace", root };
}
function formatScopeKey(scope) {
  switch (scope.kind) {
    case "project":
      return `project/${scope.projectId}`;
    case "cli_repo":
      return `cli_repo/${scope.commonGitDir}`;
    case "cli_workspace":
      return `cli_workspace/${scope.root}`;
    case "global":
      return "global";
    case "unresolved":
      return "unresolved";
  }
}
function parseExplicitScopeKey(raw) {
  const text = String(raw || "").trim();
  if (!text) return null;
  if (text === "global") return { kind: "global" };
  if (text.startsWith("project/")) {
    const pid = text.slice("project/".length).trim();
    if (isValidProjectId(pid) && !DEFAULT_PROJECT_SENTINELS.has(pid)) {
      return { kind: "project", projectId: pid };
    }
    return null;
  }
  if (text.startsWith("cli_repo/")) {
    const dir = normalizeCanonicalPath(text.slice("cli_repo/".length));
    return dir ? { kind: "cli_repo", commonGitDir: dir } : null;
  }
  if (text.startsWith("cli_workspace/")) {
    const dir = normalizeCanonicalPath(text.slice("cli_workspace/".length));
    return dir ? { kind: "cli_workspace", root: dir } : null;
  }
  return null;
}
function scopeKeysEqual(a, b) {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "project":
      return a.projectId === b.projectId;
    case "cli_repo":
      return a.commonGitDir === b.commonGitDir;
    case "cli_workspace":
      return a.root === b.root;
    case "global":
      return true;
    case "unresolved":
      return false;
  }
}
function scopeKeyToBoardDir(scope, boardsHome = resolveBoardsHome()) {
  if (scope.kind === "unresolved") {
    throw new Error("Cannot map unresolved scope to a board directory.");
  }
  if (scope.kind === "global") {
    return path.join(path.resolve(boardsHome), "boards", "global");
  }
  const canonical = formatScopeKey(scope);
  const hash = crypto.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 20);
  const label = scope.kind === "project" ? scope.projectId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 24) : path.posix.basename(scope.kind === "cli_repo" ? path.posix.dirname(scope.commonGitDir) : scope.root).replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 24) || "ws";
  return path.join(path.resolve(boardsHome), "boards", `${scope.kind}_${label}_${hash}`);
}

// src/board.ts
var KEY_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
var CORRUPT_LOCK_GRACE_MS = 2e3;
var REAP_GUARD_STALE_MS = 5e3;
var LOCK_WAIT_TIMEOUT_MS = 2e3;
var SLEEP_ARR = new Int32Array(new SharedArrayBuffer(4));
var SECRET_PATTERNS = [
  { label: "GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: "AWS access key", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { label: "PEM private key", re: /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----/ },
  { label: "API secret key", re: /\bsk-(?:live|test|proj|ant-api\d*-)?[A-Za-z0-9_-]{20,}\b/ },
  { label: "Slack token", re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { label: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { label: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ }
];
function detectSecretPattern(text) {
  const s = String(text || "");
  if (!s) return null;
  for (const { label, re } of SECRET_PATTERNS) {
    if (re.test(s)) return label;
  }
  return null;
}
function isValidBoardKey(rawKey) {
  return KEY_RE.test(String(rawKey || "").trim());
}
function normalizeBoardKey(rawKey) {
  return String(rawKey || "").trim().toLowerCase();
}
function sleepSyncMs(ms) {
  try {
    Atomics.wait(SLEEP_ARR, 0, 0, Math.max(1, ms));
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
    }
  }
}
function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = err?.code;
    return code === "EPERM";
  }
}
function isLockStale(lockPath) {
  let st;
  try {
    st = fs2.statSync(lockPath);
  } catch {
    return false;
  }
  try {
    const raw = fs2.readFileSync(lockPath, "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed.pid === "number" && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      return !isProcessAlive(parsed.pid);
    }
  } catch {
  }
  return Date.now() - st.mtimeMs > CORRUPT_LOCK_GRACE_MS;
}
function tryReapDeadLock(entriesDir, key, lockPath) {
  const reapDir = path2.join(entriesDir, `.${key}.reap`);
  try {
    fs2.mkdirSync(reapDir, { mode: 448 });
  } catch (err) {
    const code = err?.code;
    if (code === "EEXIST") {
      try {
        const st = fs2.statSync(reapDir);
        if (Date.now() - st.mtimeMs > REAP_GUARD_STALE_MS) {
          fs2.rmdirSync(reapDir);
        }
      } catch {
      }
    }
    return false;
  }
  try {
    if (isLockStale(lockPath)) {
      try {
        fs2.unlinkSync(lockPath);
        return true;
      } catch {
        return false;
      }
    }
    return false;
  } finally {
    try {
      fs2.rmdirSync(reapDir);
    } catch {
    }
  }
}
function withPerKeyLock(entriesDir, key, fn) {
  fs2.mkdirSync(entriesDir, { recursive: true, mode: 448 });
  const lockPath = path2.join(entriesDir, `.${key}.lock`);
  const nonce = `${process.pid}-${Date.now()}-${crypto2.randomBytes(6).toString("hex")}`;
  const claimPath = path2.join(entriesDir, `.${key}.claim.${nonce}`);
  const lockPayload = JSON.stringify({ pid: process.pid, nonce, createdAt: Date.now() });
  const claimFd = fs2.openSync(claimPath, "wx", 384);
  try {
    fs2.writeFileSync(claimFd, lockPayload, "utf8");
    fs2.fsyncSync(claimFd);
  } finally {
    fs2.closeSync(claimFd);
  }
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;
  let acquired = false;
  try {
    while (Date.now() < deadline) {
      try {
        fs2.linkSync(claimPath, lockPath);
        acquired = true;
        break;
      } catch (err) {
        const code = err?.code;
        if (code !== "EEXIST") {
          if (code === "EPERM" || code === "EXDEV" || code === "ENOTSUP") {
            try {
              const fd = fs2.openSync(lockPath, "wx", 384);
              try {
                fs2.writeFileSync(fd, lockPayload, "utf8");
              } finally {
                fs2.closeSync(fd);
              }
              acquired = true;
              break;
            } catch (wxErr) {
              if (wxErr?.code !== "EEXIST") throw wxErr;
            }
          } else {
            throw err;
          }
        }
        if (isLockStale(lockPath) && tryReapDeadLock(entriesDir, key, lockPath)) {
          continue;
        }
        sleepSyncMs(12);
      }
    }
  } finally {
    try {
      fs2.unlinkSync(claimPath);
    } catch {
    }
  }
  if (!acquired) {
    throw new Error(`Timed out acquiring board lock for key "${key}" (${lockPath}).`);
  }
  try {
    return fn();
  } finally {
    try {
      const cur = fs2.readFileSync(lockPath, "utf8");
      if (cur.includes(nonce)) {
        fs2.unlinkSync(lockPath);
      }
    } catch {
    }
  }
}
function writeFileAtomic(filePath, content) {
  const dir = path2.dirname(filePath);
  const base = path2.basename(filePath);
  const tmpPath = path2.join(dir, `.${base}.tmp.${process.pid}.${crypto2.randomBytes(6).toString("hex")}`);
  let fd = null;
  try {
    fd = fs2.openSync(tmpPath, "wx", 384);
    fs2.writeFileSync(fd, content, "utf8");
    fs2.fsyncSync(fd);
    fs2.closeSync(fd);
    fd = null;
    fs2.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs2.closeSync(fd);
      } catch {
      }
    }
    try {
      if (fs2.existsSync(tmpPath)) fs2.unlinkSync(tmpPath);
    } catch {
    }
    throw err;
  }
}
function yamlScalar(v) {
  return JSON.stringify(String(v ?? ""));
}
function parseYamlScalar(raw) {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return String(JSON.parse(s));
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s;
}
function isBoardEntryExpired(entry, now = Date.now()) {
  return typeof entry.expiresAt === "number" && Number.isFinite(entry.expiresAt) && entry.expiresAt <= now;
}
function computeBoardRevision(entry) {
  const canonical = JSON.stringify({
    key: entry.key,
    title: entry.title,
    body: entry.body,
    updatedAt: entry.updatedAt,
    ...entry.expiresAt !== void 0 ? { expiresAt: entry.expiresAt } : {},
    source: entry.source || null
  });
  return crypto2.createHash("sha256").update(canonical, "utf8").digest("hex").slice(0, 12);
}
function serializeBoardEntry(entry) {
  const lines = [
    "---",
    "schema: 1",
    `key: ${yamlScalar(entry.key)}`,
    `title: ${yamlScalar(entry.title)}`,
    `updatedAt: ${yamlScalar(new Date(entry.updatedAt).toISOString())}`
  ];
  if (typeof entry.expiresAt === "number" && Number.isFinite(entry.expiresAt) && entry.expiresAt > 0) {
    lines.push(`expiresAt: ${yamlScalar(new Date(entry.expiresAt).toISOString())}`);
  }
  if (entry.source?.conversationId) {
    lines.push(`sourceClient: ${yamlScalar(entry.source.client)}`);
    lines.push(`sourceSession: ${yamlScalar(entry.source.conversationId)}`);
    if (typeof entry.source.step === "number" && Number.isFinite(entry.source.step) && entry.source.step >= 0) {
      lines.push(`sourceStep: ${Math.floor(entry.source.step)}`);
    }
  }
  lines.push("---", "", entry.body.trimEnd(), "");
  return lines.join("\n");
}
function parseBoardEntryFile(filePath, scope) {
  let raw;
  let st;
  try {
    raw = fs2.readFileSync(filePath, "utf8");
    st = fs2.statSync(filePath);
  } catch {
    return null;
  }
  const slug = path2.basename(filePath, ".md");
  const normalized = raw.replace(/\r\n/g, "\n");
  let key = slug;
  let title = "";
  let updatedAt = Math.floor(st.mtimeMs || Date.now());
  let expiresAt;
  let sourceClient = "cli";
  let sourceSession = "";
  let sourceStep;
  let body = normalized.trim();
  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    if (endIdx > 0) {
      const fm = normalized.slice(4, endIdx);
      body = normalized.slice(endIdx + 5).trim();
      for (const line of fm.split("\n")) {
        const colon = line.indexOf(":");
        if (colon <= 0) continue;
        const k = line.slice(0, colon).trim();
        const v = line.slice(colon + 1).trim();
        if (k === "key") {
          const parsedKey = normalizeBoardKey(parseYamlScalar(v));
          if (isValidBoardKey(parsedKey)) key = parsedKey;
        } else if (k === "title") {
          title = parseYamlScalar(v);
        } else if (k === "updatedAt") {
          const parsed = Date.parse(parseYamlScalar(v));
          if (!Number.isNaN(parsed)) updatedAt = parsed;
        } else if (k === "expiresAt") {
          const parsed = Date.parse(parseYamlScalar(v));
          if (!Number.isNaN(parsed)) expiresAt = parsed;
        } else if (k === "sourceClient") {
          const c = parseYamlScalar(v);
          if (c === "app" || c === "cli" || c === "ide" || c === "custom") sourceClient = c;
        } else if (k === "sourceSession") {
          sourceSession = parseYamlScalar(v);
        } else if (k === "sourceStep") {
          const num = Number(v);
          if (Number.isInteger(num) && num >= 0) sourceStep = num;
        }
      }
    }
  }
  const source = sourceSession ? { client: sourceClient, conversationId: sourceSession, ...sourceStep !== void 0 ? { step: sourceStep } : {} } : void 0;
  const revision = computeBoardRevision({ key, title, body, updatedAt, expiresAt, source });
  return {
    key,
    title,
    body,
    revision,
    updatedAt,
    ...expiresAt !== void 0 ? { expiresAt } : {},
    scope,
    source,
    filePath
  };
}
function getBoardEntriesDir(scope, boardsHome = resolveBoardsHome()) {
  return path2.join(scopeKeyToBoardDir(scope, boardsHome), "entries");
}
function loadBoardEntries(scope, boardsHome = resolveBoardsHome()) {
  if (scope.kind === "unresolved") return [];
  const entriesDir = getBoardEntriesDir(scope, boardsHome);
  let files;
  try {
    files = fs2.readdirSync(entriesDir).filter((f) => f.endsWith(".md") && !f.startsWith(".")).sort();
  } catch {
    return [];
  }
  const out = [];
  for (const fn of files) {
    const parsed = parseBoardEntryFile(path2.join(entriesDir, fn), scope);
    if (parsed) out.push(parsed);
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
  return out;
}
function formatBoardEntryBlock(entry, includeScopeBadge = false) {
  const scopeTag = includeScopeBadge && entry.scope.kind === "global" ? " [global]" : "";
  const titlePart = entry.title && entry.title !== entry.key ? ` \u2014 ${entry.title}` : "";
  const srcPart = entry.source?.conversationId ? ` \xB7 from ${entry.source.conversationId.slice(0, 8)}${entry.source.step !== void 0 ? `#${entry.source.step}` : ""}` : "";
  const iso = new Date(entry.updatedAt).toISOString().slice(0, 16).replace("T", " ");
  const expPart = entry.expiresAt !== void 0 ? isBoardEntryExpired(entry) ? " \xB7 EXPIRED" : ` \xB7 expires=${new Date(entry.expiresAt).toISOString().slice(0, 10)}` : "";
  return `## ${entry.key}${scopeTag}${titlePart}
Meta: rev=${entry.revision} \xB7 updated=${iso}Z${expPart}${srcPart}
Path: ${entry.filePath}
${entry.body}`;
}
function boardReadResult(opts) {
  const boardsHome = resolveBoardsHome(opts.boardsHome);
  const maxChars = Math.max(200, Math.min(8200, Math.floor(Number(opts.maxChars) || 8200)));
  const maxBytes = Math.min(8650, maxChars + 450);
  if (opts.scope.kind === "unresolved") {
    return {
      text: 'Error: Project scope is unresolved. Pass conversationId (from [agy-recall] startup header) or scope="global".',
      isError: true
    };
  }
  let entries = loadBoardEntries(opts.scope, boardsHome);
  if (opts.includeGlobal && opts.scope.kind !== "global") {
    entries = entries.concat(loadBoardEntries({ kind: "global" }, boardsHome));
    entries.sort((a, b) => b.updatedAt - a.updatedAt || a.key.localeCompare(b.key));
  }
  let hiddenExpired = 0;
  if (!opts.includeExpired) {
    const now = Date.now();
    const active = entries.filter((e) => !isBoardEntryExpired(e, now));
    hiddenExpired = entries.length - active.length;
    entries = active;
  }
  const wantedKeys = (opts.keys || []).map(normalizeBoardKey).filter(Boolean);
  if (wantedKeys.length > 0) {
    const keySet = new Set(wantedKeys);
    entries = entries.filter((e) => keySet.has(e.key));
  }
  const q = String(opts.query || "").trim().toLowerCase();
  if (q) {
    const terms = q.split(/\s+/).filter(Boolean);
    entries = entries.filter((e) => {
      const hay = `${e.key} ${e.title} ${e.body}`.toLowerCase();
      return terms.every((t) => hay.includes(t));
    });
  }
  const scopeLabel = formatScopeKey(opts.scope);
  const expiredNote = hiddenExpired > 0 ? ` (${hiddenExpired} expired entry/entries hidden; pass includeExpired=true or prune in Dashboard.)` : "";
  if (entries.length === 0) {
    return {
      text: `Board empty for ${scopeLabel}${wantedKeys.length > 0 ? ` (keys: ${wantedKeys.join(", ")})` : ""}${q ? ` (query: "${opts.query}")` : ""}.${expiredNote}`,
      isError: false
    };
  }
  const startOffset = Math.max(0, Math.floor(Number(opts.offset) || 0));
  const slice = entries.slice(startOffset);
  if (slice.length === 0) {
    return {
      text: `No entries at offset=${startOffset} (${entries.length} total entries in ${scopeLabel}).`,
      isError: false
    };
  }
  const header = `Project board (${scopeLabel}${opts.includeGlobal && opts.scope.kind !== "global" ? " + global" : ""}, ${entries.length} entry/entries):`;
  const blocks = [header];
  let usedBytes = Buffer.byteLength(header, "utf8");
  let shownCount = 0;
  for (const entry of slice) {
    const block = `

${formatBoardEntryBlock(entry, Boolean(opts.includeGlobal))}`;
    const bBytes = Buffer.byteLength(block, "utf8");
    const reserveFooter = 180;
    if (shownCount > 0 && (usedBytes + bBytes + reserveFooter > maxBytes || blocks.join("").length + block.length + reserveFooter > maxChars)) {
      break;
    }
    if (shownCount === 0 && usedBytes + bBytes > maxBytes) {
      blocks.push(
        `

## ${entry.key} (exceeds inline budget: ${bBytes} B; read directly via read_file)
Meta: rev=${entry.revision}
Path: ${entry.filePath}`
      );
      shownCount += 1;
      break;
    }
    blocks.push(block);
    usedBytes += bBytes;
    shownCount += 1;
  }
  const remaining = slice.length - shownCount;
  if (remaining > 0) {
    blocks.push(`

(${remaining} more entry/entries omitted at entry boundary; call board_read with offset=${startOffset + shownCount}.)`);
  }
  if (expiredNote) {
    blocks.push(`

${expiredNote.trim()}`);
  }
  return { text: blocks.join(""), isError: false };
}
function boardPostResult(opts) {
  if (opts.scope.kind === "unresolved") {
    return {
      text: 'Error: Project scope is unresolved. Pass conversationId (from [agy-recall] startup header) or scope="global" before mutating a board.',
      isError: true
    };
  }
  const key = normalizeBoardKey(opts.key);
  if (!isValidBoardKey(key)) {
    return {
      text: `Error: Invalid board key "${opts.key}". Use 1..64 lowercase ASCII letters, digits, '.', '_' or '-' starting with a letter or digit (e.g. "release-command").`,
      isError: true
    };
  }
  const boardsHome = resolveBoardsHome(opts.boardsHome);
  const entriesDir = getBoardEntriesDir(opts.scope, boardsHome);
  const entryPath = path2.join(entriesDir, `${key}.md`);
  const scopeLabel = formatScopeKey(opts.scope);
  const expectedRev = String(opts.expectedRevision || "").trim();
  try {
    return withPerKeyLock(entriesDir, key, () => {
      const existing = fs2.existsSync(entryPath) ? parseBoardEntryFile(entryPath, opts.scope) : null;
      if (opts.delete) {
        if (!existing) {
          return {
            text: `Error: Board key "${key}" does not exist in ${scopeLabel}.`,
            isError: true
          };
        }
        if (!expectedRev) {
          return {
            text: `Error: Deleting "${key}" requires expectedRevision="${existing.revision}" (call board_read first).`,
            isError: true
          };
        }
        if (existing.revision !== expectedRev) {
          return {
            text: `Error: Revision conflict deleting "${key}": expected "${expectedRev}", current is "${existing.revision}". Call board_read before retrying.`,
            isError: true
          };
        }
        fs2.unlinkSync(entryPath);
        return {
          text: `Removed board key "${key}" from ${scopeLabel} (previous rev=${existing.revision}).`,
          isError: false
        };
      }
      const body = String(opts.body ?? "").trim();
      if (!body) {
        return {
          text: `Error: body is required when creating or updating board key "${key}".`,
          isError: true
        };
      }
      const secretLabel = detectSecretPattern(String(opts.title ?? "")) || detectSecretPattern(body);
      if (secretLabel) {
        return {
          text: `Error: Refusing to save board entry \u2014 detected potential secret (${secretLabel}). Remove credentials before posting to the blackboard.`,
          isError: true
        };
      }
      if (existing) {
        if (!expectedRev) {
          return {
            text: `Error: Board key "${key}" already exists in ${scopeLabel} (current rev=${existing.revision}). Pass expectedRevision="${existing.revision}" to replace it.`,
            isError: true
          };
        }
        if (existing.revision !== expectedRev) {
          return {
            text: `Error: Revision conflict updating "${key}": expected "${expectedRev}", current is "${existing.revision}". Call board_read before retrying.`,
            isError: true
          };
        }
      } else if (expectedRev) {
        return {
          text: `Error: Board key "${key}" does not exist in ${scopeLabel}, so expectedRevision="${expectedRev}" cannot match.`,
          isError: true
        };
      }
      if (opts.ttlDays !== void 0) {
        if (!Number.isFinite(opts.ttlDays) || opts.ttlDays < 0 || opts.ttlDays > 3650) {
          return {
            text: `Error: Invalid ttlDays "${String(opts.ttlDays)}". Use a number between 0 (no expiry) and 3650.`,
            isError: true
          };
        }
      }
      const title = String(opts.title ?? "").trim() || existing?.title || key;
      const updatedAt = Date.now();
      let expiresAt;
      if (opts.ttlDays !== void 0) {
        expiresAt = opts.ttlDays > 0 ? updatedAt + Math.round(opts.ttlDays * 864e5) : void 0;
      } else {
        expiresAt = existing?.expiresAt;
      }
      const serialized = serializeBoardEntry({
        key,
        title,
        body,
        updatedAt,
        expiresAt,
        source: opts.source
      });
      writeFileAtomic(entryPath, serialized);
      const saved = parseBoardEntryFile(entryPath, opts.scope);
      const verb = existing ? "Updated" : "Created";
      const expLine = saved.expiresAt !== void 0 ? `
Expires: ${new Date(saved.expiresAt).toISOString()}` : "";
      return {
        text: `${verb} board key "${saved.key}" in ${scopeLabel}
Revision: ${saved.revision}${expLine}
Path: ${saved.filePath}`,
        isError: false
      };
    });
  } catch (err) {
    return {
      text: `Error: ${err instanceof Error ? err.message : String(err)}`,
      isError: true
    };
  }
}
function pruneExpiredBoardEntries(boardsHome = resolveBoardsHome(), now = Date.now()) {
  const boardsRoot = path2.join(resolveBoardsHome(boardsHome), "boards");
  const prunedKeys = [];
  if (!fs2.existsSync(boardsRoot)) {
    return { prunedCount: 0, prunedKeys };
  }
  let boardDirs;
  try {
    boardDirs = fs2.readdirSync(boardsRoot).filter((d) => !d.startsWith("."));
  } catch {
    return { prunedCount: 0, prunedKeys };
  }
  for (const dirName of boardDirs) {
    const entriesDir = path2.join(boardsRoot, dirName, "entries");
    let files;
    try {
      files = fs2.readdirSync(entriesDir).filter((f) => f.endsWith(".md") && !f.startsWith("."));
    } catch {
      continue;
    }
    for (const fileName of files) {
      const key = path2.basename(fileName, ".md");
      if (!isValidBoardKey(key)) continue;
      const entryPath = path2.join(entriesDir, fileName);
      const parsed = parseBoardEntryFile(entryPath, { kind: "global" });
      if (!parsed || !isBoardEntryExpired(parsed, now)) continue;
      try {
        withPerKeyLock(entriesDir, key, () => {
          const recheck = fs2.existsSync(entryPath) ? parseBoardEntryFile(entryPath, { kind: "global" }) : null;
          if (recheck && isBoardEntryExpired(recheck, now)) {
            fs2.unlinkSync(entryPath);
            prunedKeys.push(`${dirName}/${key}`);
          }
        });
      } catch {
      }
    }
  }
  return { prunedCount: prunedKeys.length, prunedKeys };
}
function migrateLegacyNotes(opts) {
  const details = [];
  let imported = 0;
  let skipped = 0;
  if (opts.targetScope.kind === "unresolved") {
    throw new Error("targetScope must be resolved before migrating notes.");
  }
  const boardsHome = resolveBoardsHome(opts.boardsHome);
  const resolvedSource = path2.resolve(opts.sourceDataDir);
  const topicDirs = [
    path2.join(resolvedSource, "plugin_data", "agy-recall", "memory", "topics"),
    path2.join(resolvedSource, "plugin_data", "agy-memory", "memory", "topics"),
    path2.join(resolvedSource, "memory", "topics")
  ];
  const topicsDir = topicDirs.find((dir) => fs2.existsSync(dir)) || "";
  const legacyJsonPaths = [
    path2.join(resolvedSource, "plugin_data", "agy-recall", "notes.json"),
    path2.join(resolvedSource, "plugin_data", "agy-memory", "notes.json"),
    path2.join(resolvedSource, "notes.json")
  ];
  const legacyJson = legacyJsonPaths.find((filePath) => fs2.existsSync(filePath)) || "";
  const candidates = [];
  if (topicsDir) {
    for (const fn of fs2.readdirSync(topicsDir).filter((f) => f.endsWith(".md")).sort()) {
      const raw = fs2.readFileSync(path2.join(topicsDir, fn), "utf8").replace(/\r\n/g, "\n");
      const slug = normalizeBoardKey(path2.basename(fn, ".md").replace(/[^a-zA-Z0-9._-]/g, "-")).slice(0, 64);
      let title = slug;
      let body = raw.trim();
      let sourceSession = "";
      if (raw.startsWith("---\n")) {
        const end = raw.indexOf("\n---\n", 4);
        if (end > 0) {
          const fm = raw.slice(4, end);
          body = raw.slice(end + 5).trim();
          for (const line of fm.split("\n")) {
            const c = line.indexOf(":");
            if (c <= 0) continue;
            const k = line.slice(0, c).trim();
            const v = parseYamlScalar(line.slice(c + 1));
            if (k === "topic" && v) title = v;
            if (k === "sessionId" && v) sourceSession = v;
          }
        }
      }
      if (isValidBoardKey(slug) && body) {
        candidates.push({ key: slug, title, body, sourceSession });
      }
    }
  } else if (legacyJson) {
    try {
      const arr = JSON.parse(fs2.readFileSync(legacyJson, "utf8"));
      if (Array.isArray(arr)) {
        for (const item of arr) {
          const rawId = String(item.id || item.topic || "").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
          const body = String(item.content || "").trim();
          if (isValidBoardKey(rawId) && body) {
            candidates.push({
              key: rawId,
              title: String(item.topic || rawId),
              body,
              sourceSession: String(item.sessionId || "")
            });
          }
        }
      }
    } catch {
      details.push(`Skipped unreadable legacy notes.json at ${legacyJson}`);
    }
  }
  for (const c of candidates) {
    const existingDir = getBoardEntriesDir(opts.targetScope, boardsHome);
    const existingPath = path2.join(existingDir, `${c.key}.md`);
    if (fs2.existsSync(existingPath)) {
      skipped += 1;
      details.push(`${opts.dryRun ? "Would skip" : "Skipped"} existing key "${c.key}"`);
      continue;
    }
    if (opts.dryRun) {
      imported += 1;
      details.push(`Would import "${c.key}" -> ${formatScopeKey(opts.targetScope)}`);
      continue;
    }
    const res = boardPostResult({
      scope: opts.targetScope,
      key: c.key,
      title: c.title,
      body: c.body,
      boardsHome,
      source: c.sourceSession ? { client: "cli", conversationId: c.sourceSession } : void 0
    });
    if (!res.isError) {
      imported += 1;
      details.push(`Imported "${c.key}" -> ${formatScopeKey(opts.targetScope)}`);
    } else {
      skipped += 1;
      details.push(`Skipped "${c.key}": ${res.text}`);
    }
  }
  return { imported, skipped, details };
}

// src/dashboard.ts
import { execFileSync as execFileSync3 } from "node:child_process";
import crypto5 from "node:crypto";
import fs9 from "node:fs";
import os2 from "node:os";
import path9 from "node:path";
import { fileURLToPath } from "node:url";

// src/fts-index.ts
import fs5 from "node:fs";
import path5 from "node:path";

// src/store.ts
import { execFileSync as execFileSync2 } from "node:child_process";
import fs3 from "node:fs";
import path3 from "node:path";
var TRUNCATION_SUFFIX = "\n\u2026 [truncated to fit inline budget]";
var MAX_TURN_CACHE_ENTRIES = 64;
var MAX_FULL_CACHE_ENTRIES = 32;
var MAX_DOC_CACHE_ENTRIES = 64;
var VALID_READ_MODES = /* @__PURE__ */ new Set(["digest", "turns", "artifacts", "swarm"]);
var catalogCache = /* @__PURE__ */ new Map();
var turnsCache = /* @__PURE__ */ new Map();
var fullStepsCache = /* @__PURE__ */ new Map();
var searchDocCache = /* @__PURE__ */ new Map();
function lruSet(map, key, value, maxSize) {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxSize) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}
function statSignature(filePath) {
  try {
    const st = fs3.statSync(filePath);
    return `${Math.floor(st.mtimeMs)}:${st.size}`;
  } catch {
    return "missing";
  }
}
function resolveDataDir(overrideDir = "") {
  const roots = discoverClientDataDirs(overrideDir);
  return roots[0].dataDir;
}
function clampMaxChars(rawVal, fallback = 8200, minVal = 200, maxVal = 8200) {
  if (rawVal === void 0 || rawVal === null || rawVal === "") return fallback;
  const num = Number(rawVal);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(minVal, Math.min(maxVal, Math.floor(num)));
}
function parseAgyTimestamp(raw) {
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return raw > 1e14 ? Math.floor(raw / 1e6) : raw;
  }
  const text = String(raw ?? "").trim();
  if (!text) return 0;
  const normalized = text.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})/, "$1T$2").replace(/(\.\d{3})\d+/, "$1");
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? 0 : ms;
}
function formatRelativeTime(ms, now = Date.now()) {
  if (!ms || ms <= 0) return "unknown";
  const diffSec = Math.max(0, Math.floor((now - ms) / 1e3));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 48) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay}d ago`;
}
function formatShortDate(ms) {
  if (!ms || ms <= 0) return "";
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mi = String(d.getMinutes()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}`;
}
function trimTrailingHighSurrogate(str) {
  if (!str) return "";
  const lastCode = str.charCodeAt(str.length - 1);
  if (lastCode >= 55296 && lastCode <= 56319) {
    return str.slice(0, -1);
  }
  return str;
}
function safeSliceChars(text, maxLen) {
  const s = String(text || "");
  if (maxLen <= 0) return "";
  if (s.length <= maxLen) return s;
  return trimTrailingHighSurrogate(s.slice(0, maxLen));
}
function truncateUtf8(text, maxChars = 8200, maxBytes = 8650, customSuffix = TRUNCATION_SUFFIX) {
  const raw = String(text || "");
  const suffix = String(customSuffix || TRUNCATION_SUFFIX);
  const suffixChars = suffix.length;
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  const safeMaxChars = Math.max(
    suffixChars + 16,
    Number.isFinite(Number(maxChars)) ? Math.floor(maxChars) : 8200
  );
  const safeMaxBytes = Math.max(
    suffixBytes + 16,
    Number.isFinite(Number(maxBytes)) ? Math.floor(maxBytes) : 8650
  );
  if (raw.length <= safeMaxChars && Buffer.byteLength(raw, "utf8") <= safeMaxBytes) {
    return raw;
  }
  const budgetChars = Math.max(0, safeMaxChars - suffixChars);
  const budgetBytes = Math.max(0, safeMaxBytes - suffixBytes);
  let out = trimTrailingHighSurrogate(raw.slice(0, budgetChars));
  if (Buffer.byteLength(out, "utf8") > budgetBytes) {
    let lo = 0;
    let hi = out.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const candidate = trimTrailingHighSurrogate(out.slice(0, mid));
      if (Buffer.byteLength(candidate, "utf8") <= budgetBytes) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    out = trimTrailingHighSurrogate(out.slice(0, lo));
  }
  return `${out.trimEnd()}${suffix}`;
}
function parseQueryTokens(query) {
  const text = String(query || "").trim();
  if (!text) return [];
  const tokens = [];
  const re = /"([^"]+)"|'([^']+)'|(\S+)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const tok = (m[1] ?? m[2] ?? m[3] ?? "").trim().toLowerCase();
    if (tok) tokens.push(tok);
  }
  return [...new Set(tokens)];
}
function cleanUserRequestText(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  const reqMatch = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(s);
  if (reqMatch && reqMatch[1]) {
    s = reqMatch[1].trim();
  }
  s = s.replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, "").trim();
  s = s.replace(/<SYSTEM_MESSAGE>[\s\S]*?<\/SYSTEM_MESSAGE>/gi, "").trim();
  return s;
}
function decodeWorkspaceUris(raw) {
  let arr = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [raw];
    }
  }
  return arr.map((u) => {
    if (typeof u !== "string") return "";
    let p = u.trim();
    if (p.startsWith("file://")) {
      try {
        p = decodeURIComponent(p.replace(/^file:\/\//i, ""));
        if (/^\/[a-zA-Z]:\//.test(p)) p = p.slice(1);
      } catch {
        p = p.replace(/^file:\/\//i, "");
      }
    }
    return p;
  }).filter(Boolean);
}
function normalizeFsPath(rawPath) {
  const canon = normalizeCanonicalPath(rawPath);
  if (!canon) return "";
  return process.platform === "win32" || process.platform === "darwin" ? canon.toLowerCase() : canon;
}
function isTempPath(rawPath) {
  return isTempDirectory(rawPath);
}
function formatWorkspaceLabel(rawPath) {
  const trimmed = String(rawPath || "").trim();
  if (!trimmed) return "";
  if (isTempPath(trimmed)) return trimmed;
  const slashNorm = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  return path3.posix.basename(slashNorm) || trimmed;
}
function workspaceMatches(workspaces, filter) {
  if (!filter) return true;
  const f = normalizeFsPath(filter);
  if (!f) return true;
  if (!Array.isArray(workspaces) || workspaces.length === 0) return false;
  const isAbsFilter = f.startsWith("/") || /^[a-z]:\//.test(f);
  return workspaces.some((ws) => {
    const norm = normalizeFsPath(ws);
    if (!norm) return false;
    if (norm === f) return true;
    if (isAbsFilter) {
      return norm.startsWith(`${f}/`) || f.startsWith(`${norm}/`);
    }
    const lowNorm = norm.toLowerCase();
    const lowF = f.toLowerCase();
    const base = path3.posix.basename(lowNorm);
    return base === lowF || lowNorm.endsWith(`/${lowF}`) || lowNorm.includes(`/${lowF}/`);
  });
}
function parseSessionIdList(spec) {
  if (!spec) return [];
  const rawItems = Array.isArray(spec) ? spec : String(spec).split(",");
  return rawItems.map((item) => String(item ?? "").trim().toLowerCase()).filter(Boolean);
}
function splitClientRef(ref) {
  const trimmed = String(ref || "").trim();
  const m = /^(app|cli|ide|custom|agy):(.+)$/i.exec(trimmed);
  if (m && m[1] && m[2]) {
    const prefix = m[1].toLowerCase();
    const id = m[2].trim();
    if (prefix === "agy") return { client: null, id };
    return { client: prefix, id };
  }
  return { client: null, id: trimmed };
}
function matchesSessionId(sessionId, spec, sessionClient = "cli") {
  const items = parseSessionIdList(spec);
  if (items.length === 0) return false;
  const lowId = String(sessionId || "").toLowerCase();
  return items.some((rawItem) => {
    const { client, id } = splitClientRef(rawItem);
    if (client && client !== sessionClient) return false;
    const low = id.toLowerCase();
    if (!low) return false;
    return lowId === low || low.length >= 4 && lowId.startsWith(low);
  });
}
function getSessionPaths(dataDir, conversationId) {
  const brainDir = path3.join(dataDir, "brain", conversationId);
  const systemDir = path3.join(brainDir, ".system_generated");
  return {
    brainDir,
    systemDir,
    transcriptPath: path3.join(systemDir, "logs", "transcript.jsonl"),
    transcriptFullPath: path3.join(systemDir, "logs", "transcript_full.jsonl"),
    swarmDir: path3.join(systemDir, "swarm"),
    swarmMembersPath: path3.join(systemDir, "swarm", "members.json"),
    swarmBoardPath: path3.join(systemDir, "swarm", "board.jsonl"),
    swarmPlanPath: path3.join(systemDir, "swarm", "plan.json"),
    subagentsDir: path3.join(systemDir, "subagents")
  };
}
function listSessionArtifactFiles(brainDir, { includeMeta = false } = {}) {
  let entries;
  try {
    entries = fs3.readdirSync(brainDir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of entries) {
    if (!name.endsWith(".md") || name.endsWith(".resolved")) continue;
    const fullPath = path3.join(brainDir, name);
    let st;
    try {
      st = fs3.statSync(fullPath);
      if (!st.isFile()) continue;
    } catch {
      continue;
    }
    let summary = "";
    let updatedAt = st.mtimeMs;
    if (includeMeta) {
      const metaPath = `${fullPath}.metadata.json`;
      try {
        const meta = JSON.parse(fs3.readFileSync(metaPath, "utf8"));
        if (meta && typeof meta.summary === "string") summary = meta.summary.trim();
        if (meta && meta.updatedAt) {
          const ts = Date.parse(meta.updatedAt);
          if (!Number.isNaN(ts)) updatedAt = ts;
        }
      } catch {
      }
    }
    out.push({ name, path: fullPath, summary, updatedAt, size: st.size });
  }
  out.sort((a, b) => b.updatedAt - a.updatedAt);
  return out;
}
function buildDynamicSelectSql(columns) {
  const col = (name, fallbackExpr) => columns.has(name) ? name : `${fallbackExpr} AS ${name}`;
  return [
    "SELECT",
    [
      col("conversation_id", "''"),
      col("title", "''"),
      col("preview", "''"),
      col("step_count", "0"),
      col("last_modified_time", "''"),
      col("workspace_uris", "'[]'"),
      col("status", "''"),
      col("project_id", "''"),
      col("app_data_dir", "''"),
      col("not_fully_idle", "0"),
      col("parent_conversation_id", "''"),
      col("nesting_depth", "0"),
      col("last_user_input_time", "''")
    ].join(", "),
    "FROM conversation_summaries",
    "ORDER BY last_modified_time DESC"
  ].join(" ");
}
function mapDbRow(r) {
  return {
    conversationId: String(r.conversation_id ?? ""),
    title: String(r.title ?? ""),
    preview: String(r.preview ?? ""),
    stepCount: Number(r.step_count ?? 0),
    lastModifiedTime: String(r.last_modified_time ?? ""),
    workspaceUris: typeof r.workspace_uris === "string" ? r.workspace_uris : "[]",
    status: String(r.status ?? ""),
    projectId: String(r.project_id ?? ""),
    appDataDir: String(r.app_data_dir ?? ""),
    notFullyIdle: Boolean(Number(r.not_fully_idle ?? 0) || r.not_fully_idle === true),
    parentConversationId: String(r.parent_conversation_id ?? ""),
    nestingDepth: Number(r.nesting_depth ?? 0),
    lastUserInputTime: String(r.last_user_input_time ?? "")
  };
}
function querySummariesViaNodeSqlite(dbPath, timeoutMs) {
  const DatabaseSync = getNodeSqliteCtor();
  if (!DatabaseSync) return null;
  let db = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: timeoutMs });
    if (typeof db.exec === "function") {
      db.exec(`PRAGMA busy_timeout = ${timeoutMs};`);
    }
    const colsRaw = db.prepare("PRAGMA table_info(conversation_summaries)").all();
    const cols = new Set(colsRaw.map((c) => String(c.name ?? "")));
    if (cols.size === 0) return null;
    const rows = db.prepare(buildDynamicSelectSql(cols)).all();
    return Array.isArray(rows) ? rows.map(mapDbRow) : null;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function querySummariesViaSqliteCli(dbPath, timeoutMs) {
  for (const sqliteBin of SQLITE_CANDIDATES) {
    try {
      const colOut = execFileSync2(
        sqliteBin,
        ["-cmd", `.timeout ${timeoutMs}`, "-readonly", "-json", dbPath, "PRAGMA table_info(conversation_summaries);"],
        {
          encoding: "utf8",
          timeout: Math.max(2500, timeoutMs + 1500),
          maxBuffer: 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"]
        }
      );
      const colRows = JSON.parse(String(colOut || "[]").trim() || "[]");
      const cols = new Set(colRows.map((c) => String(c.name ?? "")));
      if (cols.size === 0) continue;
      const sql = `${buildDynamicSelectSql(cols)};`;
      const stdout = execFileSync2(sqliteBin, ["-cmd", `.timeout ${timeoutMs}`, "-readonly", "-json", dbPath, sql], {
        encoding: "utf8",
        timeout: Math.max(3e3, timeoutMs + 2e3),
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"]
      });
      const trimmed = String(stdout || "").trim();
      if (!trimmed) return [];
      const rows = JSON.parse(trimmed);
      if (!Array.isArray(rows)) continue;
      return rows.map(mapDbRow);
    } catch {
    }
  }
  return null;
}
function querySummariesViaPython(dbPath, timeoutMs) {
  const pyScript = `
import json, pathlib, sqlite3, sys
uri = pathlib.Path(sys.argv[1]).resolve().as_uri() + "?mode=ro"
con = sqlite3.connect(uri, uri=True, timeout=float(sys.argv[2]) / 1000.0)
try:
  cols = {r[1] for r in con.execute("PRAGMA table_info(conversation_summaries)").fetchall()}
  def c(name, fb): return name if name in cols else f"{fb} AS {name}"
  sql = "SELECT " + ", ".join([
    c("conversation_id", "''"), c("title", "''"), c("preview", "''"), c("step_count", "0"),
    c("last_modified_time", "''"), c("workspace_uris", "'[]'"), c("status", "''"),
    c("project_id", "''"), c("app_data_dir", "''"), c("not_fully_idle", "0"),
    c("parent_conversation_id", "''"), c("nesting_depth", "0"), c("last_user_input_time", "''")
  ]) + " FROM conversation_summaries ORDER BY last_modified_time DESC"
  rows = con.execute(sql).fetchall()
  out = []
  for r in rows:
    out.append({
      "conversationId": r[0] or "", "title": r[1] or "", "preview": r[2] or "",
      "stepCount": int(r[3] or 0), "lastModifiedTime": r[4] or "", "workspaceUris": r[5] or "[]",
      "status": r[6] or "", "projectId": r[7] or "", "appDataDir": r[8] or "",
      "notFullyIdle": bool(r[9]), "parentConversationId": r[10] or "",
      "nestingDepth": int(r[11] or 0), "lastUserInputTime": r[12] or ""
    })
  print(json.dumps(out))
finally:
  con.close()
`;
  for (const inv of PYTHON_INVOCATIONS) {
    try {
      const stdout = execFileSync2(inv.bin, [...inv.prefixArgs, "-c", pyScript, dbPath, String(timeoutMs)], {
        encoding: "utf8",
        timeout: Math.max(3e3, timeoutMs + 2e3),
        maxBuffer: 8 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"]
      });
      const parsed = JSON.parse(stdout);
      if (Array.isArray(parsed)) return parsed;
    } catch {
    }
  }
  return null;
}
function scanBrainDirsFallback(dataDir) {
  const brainRoot = path3.join(dataDir, "brain");
  let dirs = [];
  try {
    dirs = fs3.readdirSync(brainRoot);
  } catch {
    return [];
  }
  const childIds = /* @__PURE__ */ new Set();
  for (const id of dirs) {
    const p = getSessionPaths(dataDir, id);
    try {
      const subFiles = fs3.readdirSync(p.subagentsDir).filter((f) => f.endsWith(".json"));
      for (const f of subFiles) childIds.add(f.replace(/\.json$/, ""));
    } catch {
    }
    try {
      const members = JSON.parse(fs3.readFileSync(p.swarmMembersPath, "utf8"));
      for (const m of Object.values(members?.members || {})) {
        if (m?.conversation_id && m.conversation_id !== id) {
          childIds.add(m.conversation_id);
        }
      }
    } catch {
    }
  }
  const out = [];
  for (const id of dirs) {
    if (id.startsWith(".")) continue;
    const p = getSessionPaths(dataDir, id);
    let st = null;
    try {
      st = fs3.statSync(p.transcriptPath);
    } catch {
      try {
        st = fs3.statSync(p.brainDir);
      } catch {
        continue;
      }
    }
    out.push({
      conversationId: id,
      title: "",
      preview: "",
      stepCount: 0,
      lastModifiedTime: new Date(st.mtimeMs).toISOString(),
      workspaceUris: "[]",
      status: "",
      projectId: "",
      appDataDir: path3.basename(dataDir),
      notFullyIdle: false,
      parentConversationId: childIds.has(id) ? "inferred" : "",
      nestingDepth: childIds.has(id) ? 1 : 0,
      lastUserInputTime: ""
    });
  }
  out.sort((a, b) => parseAgyTimestamp(b.lastModifiedTime) - parseAgyTimestamp(a.lastModifiedTime));
  return out;
}
function computeCatalogSignature(dataDir) {
  const dbPath = path3.join(dataDir, "conversation_summaries.db");
  const walPath = `${dbPath}-wal`;
  const brainRoot = path3.join(dataDir, "brain");
  return `${statSignature(dbPath)}|${statSignature(walPath)}|${statSignature(brainRoot)}`;
}
function loadSingleRootCatalog(root) {
  const resolvedDir = path3.resolve(root.dataDir);
  const sig = computeCatalogSignature(resolvedDir);
  const cached = catalogCache.get(resolvedDir);
  if (cached && cached.sig === sig) {
    for (const entry of cached.entries) {
      if (!entry.hasTranscript && fs3.existsSync(entry.paths.transcriptPath)) {
        entry.hasTranscript = true;
      }
      if (!entry.hasSwarm && (fs3.existsSync(entry.paths.swarmMembersPath) || fs3.existsSync(entry.paths.swarmBoardPath))) {
        entry.hasSwarm = true;
      }
    }
    return cached.entries;
  }
  const dbPath = path3.join(resolvedDir, "conversation_summaries.db");
  const timeoutMs = getBusyTimeoutMs();
  let rawRows = null;
  let dbReadDegraded = false;
  if (fs3.existsSync(dbPath)) {
    rawRows = querySummariesViaNodeSqlite(dbPath, timeoutMs);
    if (!Array.isArray(rawRows)) {
      rawRows = querySummariesViaSqliteCli(dbPath, timeoutMs);
    }
    if (!Array.isArray(rawRows)) {
      rawRows = querySummariesViaPython(dbPath, timeoutMs);
    }
    if (!Array.isArray(rawRows)) {
      dbReadDegraded = true;
    }
  }
  if (!Array.isArray(rawRows)) {
    rawRows = scanBrainDirsFallback(resolvedDir);
  }
  const seen = new Set(rawRows.map((r) => r.conversationId));
  const brainRoot = path3.join(resolvedDir, "brain");
  const inferredChildIds = /* @__PURE__ */ new Set();
  try {
    const allBrainIds = fs3.readdirSync(brainRoot);
    for (const id of allBrainIds) {
      if (id.startsWith(".")) continue;
      const p = getSessionPaths(resolvedDir, id);
      try {
        for (const f of fs3.readdirSync(p.subagentsDir)) {
          if (f.endsWith(".json")) inferredChildIds.add(f.replace(/\.json$/, ""));
        }
      } catch {
      }
    }
    for (const id of allBrainIds) {
      if (id.startsWith(".") || seen.has(id)) continue;
      const p = getSessionPaths(resolvedDir, id);
      if (!fs3.existsSync(p.transcriptPath)) continue;
      const st = fs3.statSync(p.transcriptPath);
      rawRows.push({
        conversationId: id,
        title: "",
        preview: "",
        stepCount: 0,
        lastModifiedTime: new Date(st.mtimeMs).toISOString(),
        workspaceUris: "[]",
        status: "",
        projectId: "",
        appDataDir: path3.basename(resolvedDir),
        notFullyIdle: false,
        parentConversationId: inferredChildIds.has(id) ? "inferred" : "",
        nestingDepth: inferredChildIds.has(id) ? 1 : 0,
        lastUserInputTime: ""
      });
    }
  } catch {
  }
  const entries = rawRows.map((row) => {
    const paths = getSessionPaths(resolvedDir, row.conversationId);
    const workspaces = decodeWorkspaceUris(row.workspaceUris);
    const updatedMs = Math.max(
      parseAgyTimestamp(row.lastModifiedTime),
      parseAgyTimestamp(row.lastUserInputTime)
    );
    const hasTranscript = fs3.existsSync(paths.transcriptPath);
    const hasSwarm = fs3.existsSync(paths.swarmMembersPath) || fs3.existsSync(paths.swarmBoardPath);
    const isChild = Boolean(row.parentConversationId) || (row.nestingDepth || 0) > 0;
    const client = row.appDataDir ? classifyClientDir(row.appDataDir) : root.client;
    const scopeKey = resolveScopeKey({ projectId: row.projectId, workspaces });
    return {
      client,
      dataDir: resolvedDir,
      canonicalId: `${client}:${row.conversationId}`,
      sessionId: row.conversationId,
      shortId: row.conversationId.slice(0, 8),
      title: String(row.title || "").trim(),
      preview: String(row.preview || "").trim(),
      stepCount: Number(row.stepCount) || 0,
      updatedMs,
      workspaces,
      status: String(row.status || ""),
      projectId: String(row.projectId || "").trim(),
      notFullyIdle: Boolean(row.notFullyIdle),
      scopeKey,
      isChild,
      parentConversationId: String(row.parentConversationId || ""),
      hasTranscript,
      hasSwarm,
      paths
    };
  }).sort((a, b) => b.updatedMs - a.updatedMs);
  if (!dbReadDegraded) {
    catalogCache.set(resolvedDir, { sig, entries });
  }
  return entries;
}
function loadMultiClientCatalog(overrideDir = "") {
  const roots = discoverClientDataDirs(overrideDir);
  const grouped = /* @__PURE__ */ new Map();
  const clientCounts = {};
  for (const root of roots) {
    const list = loadSingleRootCatalog(root);
    clientCounts[root.client] = (clientCounts[root.client] || 0) + list.length;
    for (const entry of list) {
      const bucket = grouped.get(entry.sessionId);
      if (bucket) bucket.push(entry);
      else grouped.set(entry.sessionId, [entry]);
    }
  }
  const merged = [];
  for (const copies of grouped.values()) {
    if (copies.length === 1) {
      merged.push(copies[0]);
      continue;
    }
    copies.sort((a, b) => {
      if (b.updatedMs !== a.updatedMs) return b.updatedMs - a.updatedMs;
      const aScore = (a.hasTranscript ? 2 : 0) + (a.projectId ? 1 : 0);
      const bScore = (b.hasTranscript ? 2 : 0) + (b.projectId ? 1 : 0);
      return bScore - aScore;
    });
    const newest = copies[0];
    const transcriptBearing = copies.find((c) => c.hasTranscript) || newest;
    const swarmBearing = copies.find((c) => c.hasSwarm) || newest;
    const mergedPaths = swarmBearing === transcriptBearing ? transcriptBearing.paths : {
      ...transcriptBearing.paths,
      swarmDir: swarmBearing.paths.swarmDir,
      swarmMembersPath: swarmBearing.paths.swarmMembersPath,
      swarmBoardPath: swarmBearing.paths.swarmBoardPath,
      swarmPlanPath: swarmBearing.paths.swarmPlanPath
    };
    const distinctProjectIds = new Set(copies.map((c) => c.projectId).filter(Boolean));
    const distinctScopes = new Set(
      copies.filter((c) => c.scopeKey.kind !== "unresolved").map((c) => formatScopeKey(c.scopeKey))
    );
    const hasConflict = distinctProjectIds.size > 1 || distinctScopes.size > 1;
    const chosenProjectId = hasConflict ? "" : [...distinctProjectIds][0] || newest.projectId;
    const chosenWorkspaces = newest.workspaces.length ? newest.workspaces : transcriptBearing.workspaces;
    const chosenScope = hasConflict ? { kind: "unresolved", reason: "conflicting project_id across clients" } : resolveScopeKey({ projectId: chosenProjectId, workspaces: chosenWorkspaces });
    merged.push({
      ...newest,
      dataDir: transcriptBearing.dataDir,
      paths: mergedPaths,
      hasTranscript: copies.some((c) => c.hasTranscript),
      hasSwarm: copies.some((c) => c.hasSwarm),
      projectId: chosenProjectId,
      workspaces: chosenWorkspaces,
      scopeKey: chosenScope
    });
  }
  const entries = merged.sort((a, b) => b.updatedMs - a.updatedMs);
  const coverageLabel = Object.entries(clientCounts).map(([k, v]) => `${k}:${v}`).join(", ");
  return { entries, clientCounts, coverageLabel };
}
function resolveConversationContext(opts) {
  const cid = String(opts.conversationId || "").trim();
  const hintWorkspaces = (opts.hintWorkspaces || []).filter(Boolean);
  if (!isValidConversationId(cid)) {
    return {
      conversationId: cid,
      client: "cli",
      dataDir: opts.hintDataDir || resolveDataDir(opts.overrideDataDir),
      projectId: "",
      workspaces: hintWorkspaces,
      scopeKey: { kind: "unresolved", reason: "invalid conversationId" },
      diagnostic: "Invalid conversationId format."
    };
  }
  const catalog = opts.catalog || loadMultiClientCatalog(opts.overrideDataDir).entries;
  const summaryEntry = catalog.find((e) => e.sessionId === cid) || null;
  if (summaryEntry && summaryEntry.scopeKey.kind === "unresolved" && summaryEntry.scopeKey.reason?.includes("conflicting")) {
    return {
      conversationId: cid,
      client: summaryEntry.client,
      dataDir: summaryEntry.dataDir,
      projectId: "",
      workspaces: summaryEntry.workspaces,
      scopeKey: summaryEntry.scopeKey,
      diagnostic: summaryEntry.scopeKey.reason
    };
  }
  const roots = discoverClientDataDirs(opts.overrideDataDir);
  const candidateDirs = [];
  if (opts.hintDataDir) candidateDirs.push(path3.resolve(opts.hintDataDir));
  if (summaryEntry?.dataDir && !candidateDirs.includes(summaryEntry.dataDir)) {
    candidateDirs.push(summaryEntry.dataDir);
  }
  for (const r of roots) {
    if (!candidateDirs.includes(r.dataDir)) candidateDirs.push(r.dataDir);
  }
  const observedProjectIds = /* @__PURE__ */ new Set();
  if (summaryEntry?.projectId) observedProjectIds.add(summaryEntry.projectId);
  let protoWorkspaces = [];
  let protoDataDir = "";
  for (const dir of candidateDirs) {
    const res = readConversationDbMeta(dir, cid);
    if (res.projectId) {
      observedProjectIds.add(res.projectId);
      if (!protoDataDir) protoDataDir = dir;
    }
    if (protoWorkspaces.length === 0 && res.workspaces.length > 0) {
      protoWorkspaces = res.workspaces;
    }
  }
  if (observedProjectIds.size > 1) {
    return {
      conversationId: cid,
      client: summaryEntry?.client || classifyClientDir(protoDataDir || candidateDirs[0] || ""),
      dataDir: summaryEntry?.dataDir || protoDataDir || candidateDirs[0] || "",
      projectId: "",
      workspaces: summaryEntry?.workspaces.length ? summaryEntry.workspaces : protoWorkspaces.length ? protoWorkspaces : hintWorkspaces,
      scopeKey: { kind: "unresolved", reason: "conflicting project_id" },
      diagnostic: `Conflicting project_id values observed for ${cid}: ${[...observedProjectIds].join(", ")}.`
    };
  }
  const effectiveProjectId = [...observedProjectIds][0] || "";
  const effectiveDataDir = summaryEntry?.dataDir || protoDataDir || candidateDirs[0] || resolveDataDir(opts.overrideDataDir);
  const effectiveClient = summaryEntry?.client || classifyClientDir(effectiveDataDir);
  const effectiveWorkspaces = summaryEntry?.workspaces.length ? summaryEntry.workspaces : protoWorkspaces.length ? protoWorkspaces : hintWorkspaces;
  const scopeKey = resolveScopeKey({
    projectId: effectiveProjectId,
    workspaces: effectiveWorkspaces
  });
  return {
    conversationId: cid,
    client: effectiveClient,
    dataDir: effectiveDataDir,
    projectId: effectiveProjectId,
    workspaces: effectiveWorkspaces,
    scopeKey
  };
}
function resolveSessionEntry(overrideDir, sessionRef, catalog = null) {
  const rawRef = String(sessionRef || "").trim();
  if (!rawRef) return { entry: null, error: "sessionId is required." };
  const { client: explicitClient, id: bareRef } = splitClientRef(rawRef);
  const ref = bareRef.toLowerCase();
  const list = catalog || loadMultiClientCatalog(overrideDir).entries;
  const scoped = explicitClient ? list.filter((s) => s.client === explicitClient) : list;
  const exactMatches = scoped.filter((s) => s.sessionId.toLowerCase() === ref);
  if (exactMatches.length === 1) return { entry: exactMatches[0], error: null };
  if (exactMatches.length > 1) {
    const listStr = exactMatches.map((m) => `${m.canonicalId} (${m.title || "untitled"})`).join(", ");
    return { entry: null, error: `Ambiguous session ID "${sessionRef}"; qualify with client prefix: ${listStr}` };
  }
  if (ref.length < 4) {
    return { entry: null, error: `Session prefix "${sessionRef}" is too short (use at least 4 characters).` };
  }
  const matches = scoped.filter((s) => s.sessionId.toLowerCase().startsWith(ref));
  if (matches.length === 1) return { entry: matches[0], error: null };
  if (matches.length > 1) {
    const listStr = matches.slice(0, 5).map((m) => `${m.shortId} (${m.title || "untitled"})`).join(", ");
    return { entry: null, error: `Ambiguous session prefix "${sessionRef}"; matches: ${listStr}` };
  }
  return { entry: null, error: `No local conversation found matching "${sessionRef}".` };
}
function loadFullTranscriptStepMap(transcriptFullPath) {
  if (!transcriptFullPath || !fs3.existsSync(transcriptFullPath)) return null;
  const sig = statSignature(transcriptFullPath);
  const cached = fullStepsCache.get(transcriptFullPath);
  if (cached && cached.sig === sig) {
    return cached.stepMap;
  }
  let raw = "";
  try {
    raw = fs3.readFileSync(transcriptFullPath, "utf8");
  } catch {
    return null;
  }
  const stepMap = /* @__PURE__ */ new Map();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.includes('"USER_INPUT"') && !trimmed.includes('"PLANNER_RESPONSE"')) continue;
    let step;
    try {
      step = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (typeof step.step_index !== "number") continue;
    if (step.type === "USER_INPUT") {
      const cleaned = cleanUserRequestText(typeof step.content === "string" ? step.content : "");
      if (cleaned) stepMap.set(step.step_index, cleaned);
    } else if (step.type === "PLANNER_RESPONSE") {
      const text = typeof step.content === "string" ? step.content.trim() : "";
      if (text) stepMap.set(step.step_index, text);
    }
  }
  lruSet(fullStepsCache, transcriptFullPath, { sig, stepMap }, MAX_FULL_CACHE_ENTRIES);
  return stepMap;
}
function parseTranscriptTurns(transcriptPath, { hydrateFull = false, transcriptFullPath = "" } = {}) {
  const sig = statSignature(transcriptPath);
  if (sig === "missing") return [];
  let baseEntry = turnsCache.get(transcriptPath);
  if (!baseEntry || baseEntry.sig !== sig) {
    let raw = "";
    try {
      raw = fs3.readFileSync(transcriptPath, "utf8");
    } catch {
      return [];
    }
    const turns = [];
    let currentTurn = null;
    let hasTruncatedContent = false;
    const ensureTurn = (stepIndex, createdAt) => {
      if (!currentTurn) {
        currentTurn = {
          turnIndex: turns.length + 1,
          startStep: stepIndex,
          endStep: stepIndex,
          createdAt,
          userStepIndex: -1,
          userText: "",
          userContentTruncated: false,
          assistantResponses: [],
          tools: [],
          thoughts: [],
          models: /* @__PURE__ */ new Set()
        };
        turns.push(currentTurn);
      }
      return currentTurn;
    };
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (!trimmed.includes('"USER_INPUT"') && !trimmed.includes('"PLANNER_RESPONSE"')) continue;
      let step;
      try {
        step = JSON.parse(trimmed);
      } catch {
        continue;
      }
      const idx = typeof step.step_index === "number" ? step.step_index : -1;
      const createdAt = typeof step.created_at === "string" ? step.created_at : "";
      const contentTruncated = Array.isArray(step.truncated_fields) && step.truncated_fields.includes("content");
      if (step.type === "USER_INPUT") {
        const cleaned = cleanUserRequestText(typeof step.content === "string" ? step.content : "");
        if (!cleaned) continue;
        if (contentTruncated) hasTruncatedContent = true;
        currentTurn = {
          turnIndex: turns.length + 1,
          startStep: idx,
          endStep: idx,
          createdAt,
          userStepIndex: idx,
          userText: cleaned,
          userContentTruncated: contentTruncated,
          assistantResponses: [],
          tools: [],
          thoughts: [],
          models: /* @__PURE__ */ new Set()
        };
        turns.push(currentTurn);
        continue;
      }
      if (step.type === "PLANNER_RESPONSE") {
        const turn = ensureTurn(idx, createdAt);
        turn.endStep = idx;
        if (step.model) turn.models.add(String(step.model));
        if (typeof step.thinking === "string" && step.thinking.trim()) {
          turn.thoughts.push({ stepIndex: idx, text: step.thinking.trim() });
        }
        if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
          for (const tc of step.tool_calls) {
            if (tc?.name) turn.tools.push({ stepIndex: idx, name: String(tc.name) });
          }
        }
        if (typeof step.content === "string" && step.content.trim()) {
          if (contentTruncated) hasTruncatedContent = true;
          turn.assistantResponses.push({
            stepIndex: idx,
            createdAt,
            text: step.content.trim(),
            contentTruncated
          });
        }
      }
    }
    const materialized = turns.map((t) => {
      const lastResp = t.assistantResponses[t.assistantResponses.length - 1];
      return {
        ...t,
        models: [...t.models],
        finalAssistantText: lastResp ? lastResp.text : "",
        finalAssistantTruncated: lastResp ? Boolean(lastResp.contentTruncated) : false
      };
    });
    baseEntry = { sig, turns: materialized, hasTruncatedContent };
    lruSet(turnsCache, transcriptPath, baseEntry, MAX_TURN_CACHE_ENTRIES);
  }
  if (!hydrateFull || !baseEntry.hasTruncatedContent || !transcriptFullPath) {
    return baseEntry.turns;
  }
  const fullMap = loadFullTranscriptStepMap(transcriptFullPath);
  if (!fullMap || fullMap.size === 0) {
    return baseEntry.turns;
  }
  return baseEntry.turns.map((t) => {
    const needsUser = t.userContentTruncated && fullMap.has(t.userStepIndex);
    const needsAssistant = t.assistantResponses.some((r) => r.contentTruncated && fullMap.has(r.stepIndex));
    if (!needsUser && !needsAssistant) return t;
    const hydratedUser = needsUser ? fullMap.get(t.userStepIndex) ?? t.userText : t.userText;
    const hydratedResponses = needsAssistant ? t.assistantResponses.map(
      (r) => r.contentTruncated && fullMap.has(r.stepIndex) ? { ...r, text: fullMap.get(r.stepIndex) ?? r.text, hydrated: true } : r
    ) : t.assistantResponses;
    const lastResp = hydratedResponses[hydratedResponses.length - 1];
    return {
      ...t,
      userText: hydratedUser,
      assistantResponses: hydratedResponses,
      finalAssistantText: lastResp ? lastResp.text : "",
      hydratedFromFull: true
    };
  });
}
function parseSwarmBoardMessages(swarmBoardPath) {
  if (!swarmBoardPath || !fs3.existsSync(swarmBoardPath)) return [];
  let raw = "";
  try {
    raw = fs3.readFileSync(swarmBoardPath, "utf8");
  } catch {
    return [];
  }
  const messages = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const msg = JSON.parse(trimmed);
      messages.push({
        seq: typeof msg.seq === "number" ? msg.seq : messages.length + 1,
        time: String(msg.time ?? ""),
        agent: String(msg.agent ?? "?"),
        kind: String(msg.kind ?? ""),
        text: String(msg.text ?? "").trim()
      });
    } catch {
    }
  }
  return messages;
}
function extractSwarmBoardAgents(messages) {
  const agents = /* @__PURE__ */ new Set();
  for (const msg of messages) {
    if (msg.agent && msg.agent !== "?") agents.add(msg.agent);
    if (msg.kind === "brief") {
      const m = /^@([a-z0-9][a-z0-9_-]{0,24})\b/i.exec(msg.text);
      if (m && m[1] && m[1].toLowerCase() !== "all") agents.add(m[1]);
    }
  }
  return [...agents];
}
function splitFileLines(content) {
  if (!content) return [];
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}
function getSearchableSessionDoc(entry, { includeFullTranscript = true, budget } = {}) {
  const cacheKey = entry.canonicalId;
  const transcriptSig = entry.hasTranscript ? statSignature(entry.paths.transcriptPath) : "none";
  const fullSig = includeFullTranscript && entry.hasTranscript && fs3.existsSync(entry.paths.transcriptFullPath) ? statSignature(entry.paths.transcriptFullPath) : "none";
  const boardSig = entry.hasSwarm ? statSignature(entry.paths.swarmBoardPath) : "none";
  const artifactsMeta = listSessionArtifactFiles(entry.paths.brainDir, { includeMeta: false });
  const artSig = artifactsMeta.map((a) => `${a.name}:${Math.floor(a.updatedAt)}:${a.size}`).join(",");
  const combinedSig = `${transcriptSig}|${fullSig}|${boardSig}|${artSig}`;
  const cached = searchDocCache.get(cacheKey);
  if (cached && cached.sig === combinedSig) {
    return cached.doc;
  }
  const messages = [];
  let latestTranscriptMtimeMs = 0;
  let inFlightUserStepIndex = -1;
  if (entry.hasTranscript) {
    try {
      const st = fs3.statSync(entry.paths.transcriptPath);
      latestTranscriptMtimeMs = st.mtimeMs || 0;
      if (budget) budget.bytesRead += st.size;
    } catch (err) {
      latestTranscriptMtimeMs = 0;
      if (budget) {
        budget.incomplete = true;
        budget.reason = `transcript stat error (${err instanceof Error ? err.message : "stat failed"})`;
      }
    }
    const turns = parseTranscriptTurns(entry.paths.transcriptPath, {
      hydrateFull: includeFullTranscript,
      transcriptFullPath: entry.paths.transcriptFullPath
    });
    for (const turn of turns) {
      if (turn.userText) {
        messages.push({
          stepIndex: turn.userStepIndex >= 0 ? turn.userStepIndex : turn.startStep,
          role: "user",
          date: formatShortDate(parseAgyTimestamp(turn.createdAt)),
          text: turn.userText,
          lowText: turn.userText.toLowerCase()
        });
      }
      for (const resp of turn.assistantResponses) {
        if (!resp.text) continue;
        messages.push({
          stepIndex: resp.stepIndex,
          role: "assistant",
          date: formatShortDate(parseAgyTimestamp(resp.createdAt)),
          text: resp.text,
          lowText: resp.text.toLowerCase()
        });
      }
    }
    if (turns.length > 0) {
      const lastTurn = turns[turns.length - 1];
      if (lastTurn.userText && lastTurn.assistantResponses.length === 0) {
        inFlightUserStepIndex = lastTurn.userStepIndex >= 0 ? lastTurn.userStepIndex : lastTurn.startStep;
      }
    }
  }
  const artifacts = [];
  for (const art of artifactsMeta) {
    try {
      const content = fs3.readFileSync(art.path, "utf8");
      if (budget) budget.bytesRead += Buffer.byteLength(content, "utf8");
      const lineCount = splitFileLines(content).length;
      const combined = `${art.name}
${content}`;
      artifacts.push({
        name: art.name,
        path: art.path,
        updatedAt: art.updatedAt,
        lineCount,
        content,
        lowCombined: combined.toLowerCase()
      });
    } catch {
    }
  }
  const board = entry.hasSwarm ? parseSwarmBoardMessages(entry.paths.swarmBoardPath).map((msg) => ({
    ...msg,
    date: msg.time.slice(5, 16),
    lowText: `${msg.agent} ${msg.text}`.toLowerCase()
  })) : [];
  const doc = {
    messages,
    artifacts,
    board,
    latestTranscriptMtimeMs,
    inFlightUserStepIndex
  };
  lruSet(searchDocCache, cacheKey, { sig: combinedSig, doc }, MAX_DOC_CACHE_ENTRIES);
  return doc;
}
function isSessionDocCached(entry) {
  return searchDocCache.has(entry.canonicalId);
}
function summarizeToolCounts(tools, maxDistinct = 4) {
  if (!Array.isArray(tools) || tools.length === 0) return "";
  const counts = /* @__PURE__ */ new Map();
  for (const tc of tools) {
    counts.set(tc.name, (counts.get(tc.name) || 0) + 1);
  }
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
  const shown = sorted.slice(0, maxDistinct).map(([name, count]) => count > 1 ? `${name}\xD7${count}` : name);
  const extra = sorted.length > maxDistinct ? `, +${sorted.length - maxDistinct} more` : "";
  return `${shown.join(", ")}${extra}`;
}
function formatSwarmMode(entry, {
  tailMessages = 20,
  startSeq = null,
  endSeq = null,
  query = "",
  safeMaxChars = 8200
}) {
  if (!entry.hasSwarm) {
    return {
      text: truncateUtf8(`Session ${entry.shortId} (${entry.title || "untitled"}) has no Swarm data.`, safeMaxChars),
      isError: false
    };
  }
  const headerLines = [`Swarm for ${entry.shortId} (${entry.title || "untitled"}):`];
  let membersLoaded = false;
  try {
    const membersObj = JSON.parse(fs3.readFileSync(entry.paths.swarmMembersPath, "utf8"));
    if (membersObj?.title) headerLines.push(`Title: ${membersObj.title}`);
    const roster = Object.entries(membersObj?.members || {}).map(
      ([name, info]) => `${name} (${info.role || "worker"}, ${info.phase || "unknown"}${info.applied_model || info.model ? `, ${info.applied_model || info.model}` : ""})`
    );
    if (roster.length > 0) {
      headerLines.push(`Members (${roster.length}): ${roster.join(" | ")}`);
      membersLoaded = true;
    }
  } catch {
  }
  const allMessages = parseSwarmBoardMessages(entry.paths.swarmBoardPath);
  if (allMessages.length === 0) {
    headerLines.push("(No board.jsonl messages)");
    return { text: truncateUtf8(headerLines.join("\n"), safeMaxChars), isError: false };
  }
  const boardAgents = extractSwarmBoardAgents(allMessages);
  if (!membersLoaded && boardAgents.length > 0) {
    headerLines.push(`Board agents (${boardAgents.length}): ${boardAgents.join(", ")}`);
  }
  const queryTerms = parseQueryTokens(query);
  const hasStartSeq = typeof startSeq === "number" && Number.isFinite(startSeq);
  const hasEndSeq = typeof endSeq === "number" && Number.isFinite(endSeq);
  let matched = allMessages;
  if (hasStartSeq || hasEndSeq) {
    const sSeq = hasStartSeq ? startSeq : -Infinity;
    const eSeq = hasEndSeq ? endSeq : Infinity;
    matched = matched.filter((m) => m.seq >= sSeq && m.seq <= eSeq);
  }
  if (queryTerms.length > 0) {
    matched = matched.filter((m) => {
      const hay = `${m.agent} ${m.kind} ${m.text}`.toLowerCase();
      return queryTerms.every((t) => hay.includes(t));
    });
  }
  const firstAll = allMessages[0];
  const lastAll = allMessages[allMessages.length - 1];
  if (matched.length === 0) {
    headerLines.push(
      `No board messages matched filter (board range: #${firstAll.seq}-#${lastAll.seq}, ${allMessages.length} total messages).`
    );
    return { text: truncateUtf8(headerLines.join("\n"), safeMaxChars), isError: false };
  }
  const limitMsgs = Math.max(1, Math.min(100, Number(tailMessages) || 20));
  const forwardFromStart = hasStartSeq && !hasEndSeq;
  const candidateSlice = forwardFromStart ? matched.slice(0, limitMsgs) : matched.slice(-limitMsgs);
  const reserveForSummaryAndFooter = 360 + Buffer.byteLength(query, "utf8");
  const headerText = headerLines.join("\n");
  const maxBodyChars = Math.max(400, safeMaxChars - headerText.length - reserveForSummaryAndFooter);
  const maxBodyBytes = Math.max(400, 8650 - Buffer.byteLength(headerText, "utf8") - reserveForSummaryAndFooter);
  const bodyClipLen = candidateSlice.length === 1 ? maxBodyChars : candidateSlice.length <= 4 ? Math.max(1600, Math.floor((maxBodyChars - candidateSlice.length * 90) / candidateSlice.length)) : candidateSlice.length <= 12 ? 900 : 480;
  const formatMsgBlock = (msg) => {
    const body = msg.text;
    const msgHeader = `
[#${msg.seq} ${msg.time || ""} \xB7 ${msg.agent}${msg.kind ? ` (${msg.kind})` : ""}]
`;
    const msgHeaderBytes = Buffer.byteLength(msgHeader, "utf8");
    const effectiveCharClip = Math.max(200, bodyClipLen - msgHeader.length);
    const effectiveByteClip = Math.max(
      200,
      (candidateSlice.length === 1 ? maxBodyBytes : Math.min(maxBodyBytes, bodyClipLen * 2)) - msgHeaderBytes
    );
    const bodyBytes = Buffer.byteLength(body, "utf8");
    if (body.length <= effectiveCharClip && bodyBytes <= effectiveByteClip) {
      return `${msgHeader}${body}`;
    }
    const hint = candidateSlice.length === 1 ? `\u2026 [clipped (${body.length} chars / ${bodyBytes} B); full board: ${entry.paths.swarmBoardPath}]` : `\u2026 [clipped (${body.length} chars); pass startSeq=${msg.seq} endSeq=${msg.seq} for full message]`;
    return `${msgHeader}${truncateUtf8(body, effectiveCharClip, effectiveByteClip, hint)}`;
  };
  const chosen = [];
  let usedChars = 0;
  let usedBytes = 0;
  if (forwardFromStart) {
    for (const msg of candidateSlice) {
      const block = formatMsgBlock(msg);
      const bBytes = Buffer.byteLength(block, "utf8");
      if (chosen.length > 0 && (usedChars + block.length > maxBodyChars || usedBytes + bBytes > maxBodyBytes)) {
        break;
      }
      chosen.push({ msg, block });
      usedChars += block.length;
      usedBytes += bBytes;
    }
  } else {
    for (let i = candidateSlice.length - 1; i >= 0; i -= 1) {
      const msg = candidateSlice[i];
      const block = formatMsgBlock(msg);
      const bBytes = Buffer.byteLength(block, "utf8");
      if (chosen.length > 0 && (usedChars + block.length > maxBodyChars || usedBytes + bBytes > maxBodyBytes)) {
        break;
      }
      chosen.push({ msg, block });
      usedChars += block.length;
      usedBytes += bBytes;
    }
    chosen.reverse();
  }
  const firstShownSeq = chosen[0].msg.seq;
  const lastShownSeq = chosen[chosen.length - 1].msg.seq;
  const filterNote = queryTerms.length > 0 ? `, query="${query}"` : "";
  const orderNote = forwardFromStart ? "" : "; newest preserved";
  const out = [
    headerText,
    "",
    `Board messages (showing #${firstShownSeq}-#${lastShownSeq}, ${chosen.length} of ${matched.length} matching / ${allMessages.length} total${filterNote}${orderNote}):`
  ];
  for (const item of chosen) {
    out.push(item.block);
  }
  if (chosen.length < allMessages.length) {
    out.push(
      `
Tip: board spans #${firstAll.seq}-#${lastAll.seq}. Pass startSeq/endSeq or query to inspect specific messages without truncation.`
    );
  }
  return { text: truncateUtf8(out.join("\n"), safeMaxChars), isError: false };
}
function formatArtifactsMode(entry, artifacts, {
  artifactName = "",
  startLine = 1,
  endLine = 180,
  safeMaxChars = 8200
}) {
  if (artifacts.length === 0) {
    return {
      text: `Session ${entry.shortId} (${entry.title || "untitled"}) has no Markdown artifacts.`,
      isError: false
    };
  }
  if (!artifactName) {
    const out = [`Artifacts in ${entry.shortId} (${entry.title || "untitled"}):`];
    for (const a of artifacts) {
      let lineCount = 0;
      try {
        lineCount = splitFileLines(fs3.readFileSync(a.path, "utf8")).length;
      } catch {
      }
      out.push(`- ${a.name} (${lineCount} lines, ${a.size} B) \u2014 Path: ${a.path}`);
      if (a.summary) out.push(`  ${(a.summary.split("\n")[0] ?? "").slice(0, 180)}`);
    }
    out.push(
      "\nTip: For full reads of large Markdown artifacts (>100 lines), call built-in read_file(Path) directly or pass artifactName + startLine/endLine."
    );
    return { text: truncateUtf8(out.join("\n"), safeMaxChars), isError: false };
  }
  const target = artifacts.find(
    (a) => a.name.toLowerCase() === artifactName.toLowerCase() || a.name.toLowerCase().includes(artifactName.toLowerCase())
  );
  if (!target) {
    return {
      text: `Error: Artifact "${artifactName}" not found in ${entry.shortId}. Available: ${artifacts.map((a) => a.name).join(", ")}`,
      isError: true
    };
  }
  const allLines = splitFileLines(fs3.readFileSync(target.path, "utf8"));
  const totalLines = allLines.length;
  const sLine = Math.max(1, Math.floor(Number(startLine) || 1));
  if (sLine > totalLines) {
    return {
      text: `Error: Artifact ${target.name} has only ${totalLines} lines (requested startLine=${sLine}). Path: ${target.path}`,
      isError: true
    };
  }
  const requestedEnd = endLine !== void 0 && endLine !== null && Number.isFinite(Number(endLine)) ? Math.floor(Number(endLine)) : sLine + 179;
  const eLine = Math.min(totalLines, Math.max(sLine, requestedEnd));
  const headerReserve = 280 + target.path.length;
  const maxBodyChars = Math.max(200, safeMaxChars - headerReserve);
  const maxBodyBytes = Math.max(200, 8650 - headerReserve);
  const renderedLines = [];
  let usedChars = 0;
  let usedBytes = 0;
  let actualEndLine = sLine - 1;
  for (let lineNo = sLine; lineNo <= eLine; lineNo += 1) {
    const formatted = `${lineNo}: ${allLines[lineNo - 1] ?? ""}`;
    const addChars = formatted.length + 1;
    const addBytes = Buffer.byteLength(formatted, "utf8") + 1;
    if (renderedLines.length > 0 && (usedChars + addChars > maxBodyChars || usedBytes + addBytes > maxBodyBytes)) {
      break;
    }
    renderedLines.push(formatted);
    usedChars += addChars;
    usedBytes += addBytes;
    actualEndLine = lineNo;
  }
  const truncatedByBudget = actualEndLine < eLine;
  const header = `Artifact ${target.name} (${entry.shortId}, showing lines ${sLine}-${actualEndLine} of ${totalLines}${truncatedByBudget ? `; budget-truncated at line ${actualEndLine}` : ""}):
Path: ${target.path}`;
  const footer = actualEndLine < totalLines ? `

\u2026 [lines ${actualEndLine + 1}-${totalLines} not shown; use built-in read_file("${target.path}", StartLine=${actualEndLine + 1}, EndLine=${totalLines}) or startLine=${actualEndLine + 1}]` : "";
  return {
    text: truncateUtf8(`${header}

${renderedLines.join("\n")}${footer}`, safeMaxChars),
    isError: false
  };
}
function measureSessionRawBytes(entry, includeSwarm = false) {
  let fullSize = 0;
  let compactSize = 0;
  try {
    if (entry.paths.transcriptFullPath && fs3.existsSync(entry.paths.transcriptFullPath)) {
      fullSize = fs3.statSync(entry.paths.transcriptFullPath).size;
    }
  } catch {
    fullSize = 0;
  }
  try {
    if (entry.paths.transcriptPath && fs3.existsSync(entry.paths.transcriptPath)) {
      compactSize = fs3.statSync(entry.paths.transcriptPath).size;
    }
  } catch {
    compactSize = 0;
  }
  let total = Math.max(fullSize, compactSize);
  if (includeSwarm) {
    try {
      if (entry.paths.swarmBoardPath && fs3.existsSync(entry.paths.swarmBoardPath)) {
        total += fs3.statSync(entry.paths.swarmBoardPath).size;
      }
    } catch {
    }
  }
  return total;
}
function readSessionResult(opts = {}) {
  const {
    dataDir = "",
    sessionId = "",
    mode = "digest",
    startStep = null,
    endStep = null,
    tailTurns = 6,
    includeTools = false,
    includeThinking = false,
    artifactName = "",
    startLine = 1,
    endLine = 180,
    tailMessages = 20,
    startSeq = null,
    endSeq = null,
    query = "",
    charOffset = 0,
    maxChars = 8200
  } = opts;
  const safeMode = String(mode || "digest").trim().toLowerCase();
  if (!VALID_READ_MODES.has(safeMode)) {
    return {
      text: `Error: Invalid mode "${mode}". Expected one of: digest, turns, artifacts, swarm.`,
      isError: true
    };
  }
  const safeMaxChars = clampMaxChars(maxChars, 8200);
  const { entry, error } = resolveSessionEntry(dataDir, sessionId, null);
  if (error || !entry) {
    return { text: `Error: ${error || "Session not found."}`, isError: true };
  }
  const artifacts = listSessionArtifactFiles(entry.paths.brainDir, { includeMeta: safeMode === "artifacts" });
  const wsStr = entry.workspaces.join(", ") || "(unknown)";
  const attachRaw = (res) => {
    if (res.isError) return res;
    const rawBytes = measureSessionRawBytes(entry, safeMode === "swarm");
    return rawBytes > 0 ? { ...res, rawBytes } : res;
  };
  if (safeMode === "artifacts") {
    return attachRaw(formatArtifactsMode(entry, artifacts, { artifactName, startLine, endLine, safeMaxChars }));
  }
  if (safeMode === "swarm") {
    return attachRaw(formatSwarmMode(entry, { tailMessages, startSeq, endSeq, query, safeMaxChars }));
  }
  const turns = parseTranscriptTurns(entry.paths.transcriptPath, {
    hydrateFull: safeMode === "turns",
    transcriptFullPath: entry.paths.transcriptFullPath
  });
  if (turns.length === 0) {
    return {
      text: `Session ${entry.shortId} (${entry.title || "untitled"}) has no readable transcript turns yet.`,
      isError: false
    };
  }
  const firstStep = turns[0].startStep;
  const lastStep = turns[turns.length - 1].endStep;
  const headerLines = [
    `Session: ${entry.sessionId} (client=${entry.client}, scope=${formatScopeKey(entry.scopeKey)})`,
    `Title: ${entry.title || "(untitled)"}`,
    `Workspace: ${wsStr}`,
    `Updated: ${formatShortDate(entry.updatedMs)} (${formatRelativeTime(entry.updatedMs)}) \xB7 Turns: ${turns.length} \xB7 Steps: #${firstStep}-#${lastStep} (${entry.stepCount || lastStep + 1} total)`
  ];
  if (artifacts.length > 0) {
    const artSummary = artifacts.map((a) => `${a.name} (${a.path})`).join(", ");
    headerLines.push(`Artifacts (${artifacts.length}): ${artSummary}`);
  }
  if (entry.hasSwarm) {
    try {
      const m = JSON.parse(fs3.readFileSync(entry.paths.swarmMembersPath, "utf8"));
      const names = Object.keys(m?.members || {}).filter((n) => n !== "coordinator");
      headerLines.push(`Swarm: "${m?.title || ""}" (${names.length} workers: ${names.slice(0, 8).join(", ")})`);
    } catch {
      const boardMsgs = parseSwarmBoardMessages(entry.paths.swarmBoardPath);
      const agents = extractSwarmBoardAgents(boardMsgs).filter((n) => n !== "coordinator");
      if (boardMsgs.length > 0) {
        headerLines.push(
          `Swarm: ${boardMsgs.length} board msgs (#${boardMsgs[0].seq}-#${boardMsgs[boardMsgs.length - 1].seq}; agents: ${agents.slice(0, 8).join(", ")}) \u2014 use mode="swarm"`
        );
      } else {
        headerLines.push('Swarm: active/recorded (use mode="swarm" to inspect board)');
      }
    }
  }
  if (safeMode === "digest") {
    const compact = turns.length > 6;
    const userLimit = compact ? 130 : 180;
    const ansLimit = compact ? 200 : 260;
    const formatDigestTurn = (t) => {
      const userOneLine = t.userText.replace(/\s+/g, " ").trim();
      const userClip = userOneLine.length > userLimit ? `${safeSliceChars(userOneLine, userLimit - 1)}\u2026` : userOneLine;
      const ansClean = t.finalAssistantText.replace(/\s+/g, " ").trim();
      let ansLine = "";
      if (ansClean) {
        ansLine = ansClean.length > ansLimit ? `${safeSliceChars(ansClean, ansLimit - 1)}\u2026` : ansClean;
      } else if (t.tools.length > 0) {
        ansLine = `[no final reply; tools: ${summarizeToolCounts(t.tools)}]`;
      }
      const toolTag = t.tools.length > 0 ? ` [${t.tools.length} tools]` : "";
      const timeTag = t.createdAt ? ` ${formatShortDate(parseAgyTimestamp(t.createdAt))}` : "";
      const block = [`
Turn ${t.turnIndex} (#${t.startStep}-${t.endStep}${timeTag})${toolTag}:`];
      if (userClip) block.push(`  User: ${userClip}`);
      if (ansLine) block.push(`  Assistant: ${ansLine}`);
      return block.join("\n");
    };
    const headCount = 2;
    const tailCount = 10;
    const out = [...headerLines, "", "Conversation Digest:"];
    if (turns.length <= headCount + tailCount) {
      for (const t of turns) out.push(formatDigestTurn(t));
    } else {
      const pickedIndices = /* @__PURE__ */ new Set();
      for (let i = 0; i < headCount; i += 1) pickedIndices.add(i);
      for (let i = turns.length - tailCount; i < turns.length; i += 1) pickedIndices.add(i);
      const baseText = [
        ...out,
        ...[...pickedIndices].sort((a, b) => a - b).map((idx) => formatDigestTurn(turns[idx]))
      ].join("\n");
      const remainingChars = safeMaxChars - baseText.length - 360;
      const remainingBytes = 8650 - Buffer.byteLength(baseText, "utf8") - 360;
      if (remainingChars > 400 && remainingBytes > 400) {
        const middleCandidates = [];
        for (let i = headCount; i < turns.length - tailCount; i += 1) {
          const t = turns[i];
          const replySignal = Math.min(40, Math.floor(t.finalAssistantText.length / 40));
          const toolSignal = Math.min(30, t.tools.length * 3);
          const signal = (t.userText ? 15 : 0) + replySignal + toolSignal;
          if (signal > 0) {
            middleCandidates.push({ idx: i, signal, rendered: formatDigestTurn(t) });
          }
        }
        middleCandidates.sort((a, b) => b.signal - a.signal);
        let addedChars = 0;
        let addedBytes = 0;
        for (const cand of middleCandidates) {
          if (pickedIndices.size >= headCount + tailCount + 8) break;
          const cBytes = Buffer.byteLength(cand.rendered, "utf8") + 1;
          if (addedChars + cand.rendered.length + 1 > remainingChars || addedBytes + cBytes > remainingBytes) {
            continue;
          }
          pickedIndices.add(cand.idx);
          addedChars += cand.rendered.length + 1;
          addedBytes += cBytes;
        }
      }
      const sortedPicked = [...pickedIndices].sort((a, b) => a - b);
      let prevIdx = -1;
      for (const idx of sortedPicked) {
        if (prevIdx >= 0 && idx > prevIdx + 1) {
          const omitted = idx - prevIdx - 1;
          const midStart = turns[prevIdx + 1].startStep;
          const midEnd = turns[idx - 1].endStep;
          out.push(`
\u2026 (${omitted} turn(s) omitted, steps #${midStart}-${midEnd}) \u2026`);
        }
        out.push(formatDigestTurn(turns[idx]));
        prevIdx = idx;
      }
      out.push(
        `
Tip: use search_sessions(sessionId="${entry.shortId}", query="...") to jump to specific topics, or read_session(sessionId="${entry.shortId}", mode="turns", startStep=..., endStep=...).`
      );
    }
    return attachRaw({ text: truncateUtf8(out.join("\n"), safeMaxChars), isError: false });
  }
  let selected = turns;
  const hasStartStep = typeof startStep === "number" && Number.isFinite(startStep);
  const hasEndStep = typeof endStep === "number" && Number.isFinite(endStep);
  if (hasStartStep || hasEndStep) {
    const s = hasStartStep ? startStep : -Infinity;
    const e = hasEndStep ? endStep : Infinity;
    selected = turns.filter((t) => t.endStep >= s && t.startStep <= e);
    if (selected.length === 0) {
      return {
        text: `Error: No turns matched steps #${hasStartStep ? startStep : "start"}-#${hasEndStep ? endStep : "end"} in ${entry.shortId}. Valid step range: #${firstStep}-#${lastStep} (${turns.length} turns).`,
        isError: true
      };
    }
  } else {
    const count = Math.max(1, Math.min(40, Number(tailTurns) || 6));
    selected = turns.slice(-count);
  }
  const bodyLines = [];
  for (const t of selected) {
    const modelTag = t.models.length > 0 ? ` \xB7 ${t.models.join(", ")}` : "";
    const fullTag = t.hydratedFromFull ? " \xB7 full" : "";
    bodyLines.push(`
--- Turn ${t.turnIndex} (#${t.startStep}-${t.endStep}${modelTag}${fullTag}) ---`);
    if (t.userText) bodyLines.push(`User:
${t.userText}`);
    if (includeTools && t.tools.length > 0) {
      bodyLines.push(`Tools: ${summarizeToolCounts(t.tools, 12)}`);
    }
    if (includeThinking && t.thoughts.length > 0) {
      const combined2 = t.thoughts.map((th) => th.text).join("\n---\n");
      bodyLines.push(`Thinking:
${safeSliceChars(combined2, 1200)}${combined2.length > 1200 ? "\u2026" : ""}`);
    }
    if (t.finalAssistantText) {
      bodyLines.push(`Assistant:
${t.finalAssistantText}`);
    } else if (t.tools.length > 0) {
      bodyLines.push(`Assistant: [no final reply; tools: ${summarizeToolCounts(t.tools)}]`);
    }
  }
  const fullBody = bodyLines.join("\n");
  const safeOffset = Math.max(0, Math.floor(Number(charOffset) || 0));
  if (safeOffset > 0 && safeOffset >= fullBody.length) {
    return {
      text: `Error: charOffset=${safeOffset} exceeds total turns body length (${fullBody.length} chars).`,
      isError: true
    };
  }
  const slicedBody = safeOffset > 0 ? fullBody.slice(safeOffset) : fullBody;
  const headerBlock = [
    ...headerLines,
    "",
    `Showing ${selected.length} of ${turns.length} turns${safeOffset > 0 ? ` (charOffset=${safeOffset}/${fullBody.length})` : ""}:`
  ].join("\n");
  const combined = `${headerBlock}
${slicedBody}`;
  if (combined.length <= safeMaxChars && Buffer.byteLength(combined, "utf8") <= 8650) {
    return attachRaw({ text: combined, isError: false });
  }
  const footerPlaceholder = `
\u2026 [truncated; pass charOffset=${safeOffset + safeMaxChars} (of ${fullBody.length}) to read more]`;
  const maxContentChars = Math.max(200, safeMaxChars - headerBlock.length - 1 - footerPlaceholder.length - 12);
  const maxContentBytes = Math.max(
    200,
    8650 - Buffer.byteLength(headerBlock, "utf8") - 1 - Buffer.byteLength(footerPlaceholder, "utf8") - 12
  );
  let chunk = trimTrailingHighSurrogate(slicedBody.slice(0, maxContentChars));
  if (Buffer.byteLength(chunk, "utf8") > maxContentBytes) {
    let lo = 0;
    let hi = chunk.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const cand = trimTrailingHighSurrogate(chunk.slice(0, mid));
      if (Buffer.byteLength(cand, "utf8") <= maxContentBytes) lo = mid;
      else hi = mid - 1;
    }
    chunk = trimTrailingHighSurrogate(chunk.slice(0, lo));
  }
  const nextOffset = safeOffset + chunk.length;
  const footer = `
\u2026 [truncated; pass charOffset=${nextOffset} (of ${fullBody.length}) to read more]`;
  return attachRaw({ text: truncateUtf8(`${headerBlock}
${chunk.trimEnd()}${footer}`, safeMaxChars), isError: false });
}

// src/stream.ts
import fs4 from "node:fs";
import path4 from "node:path";
var CHUNK_BYTES = 64 * 1024;
function createScanBudget(maxScanBytes = 32 * 1024 * 1024, maxScanMs = 2500) {
  return {
    maxScanBytes,
    maxScanMs,
    startedAtMs: Date.now(),
    bytesRead: 0,
    sessionsScanned: 0,
    incomplete: false,
    reason: ""
  };
}
function checkScanBudget(budget) {
  if (!budget) return true;
  if (budget.incomplete) return false;
  if (budget.bytesRead >= budget.maxScanBytes) {
    budget.incomplete = true;
    budget.reason = `byte budget (${Math.round(budget.maxScanBytes / (1024 * 1024))} MB) reached`;
    return false;
  }
  if (Date.now() - budget.startedAtMs >= budget.maxScanMs) {
    budget.incomplete = true;
    budget.reason = `time budget (${budget.maxScanMs} ms) reached`;
    return false;
  }
  return true;
}
function streamJsonlFromOffset(filePath, startOffset, onLine, budget) {
  let fd = null;
  try {
    fd = fs4.openSync(filePath, "r");
    const st = fs4.fstatSync(fd);
    const size = st.size;
    const mtimeMs = st.mtimeMs;
    let pos = Math.max(0, startOffset);
    if (pos >= size) {
      return { newOffset: size, eof: true, size, mtimeMs, ioError: false };
    }
    const buf = Buffer.allocUnsafe(CHUNK_BYTES);
    let carryParts = [];
    let carryLen = 0;
    let consumedBytes = pos;
    while (pos < size) {
      if (budget && !checkScanBudget(budget)) {
        return { newOffset: consumedBytes, eof: false, size, mtimeMs, ioError: false };
      }
      const remainingBudget = budget ? Math.max(1, budget.maxScanBytes - budget.bytesRead) : CHUNK_BYTES;
      const toRead = Math.min(CHUNK_BYTES, size - pos, remainingBudget);
      const n = fs4.readSync(fd, buf, 0, toRead, pos);
      if (n <= 0) break;
      pos += n;
      if (budget) budget.bytesRead += n;
      const slice = buf.subarray(0, n);
      let segStart = 0;
      for (let i = 0; i < n; i += 1) {
        if (slice[i] === 10) {
          let lineBuf;
          const tailSlice = slice.subarray(segStart, i);
          if (carryLen > 0) {
            carryParts.push(tailSlice);
            lineBuf = Buffer.concat(carryParts, carryLen + tailSlice.length);
            carryParts = [];
            carryLen = 0;
          } else {
            lineBuf = tailSlice;
          }
          consumedBytes += lineBuf.length + 1;
          segStart = i + 1;
          const line = lineBuf.toString("utf8").trim();
          if (line) onLine(line);
        }
      }
      if (segStart < n) {
        const rem = Buffer.from(slice.subarray(segStart));
        carryParts.push(rem);
        carryLen += rem.length;
      }
    }
    if (carryLen > 0 && pos >= size) {
      const trailing = Buffer.concat(carryParts, carryLen);
      const trimmed = trailing.toString("utf8").trim();
      if (trimmed) {
        let validJson = false;
        try {
          JSON.parse(trimmed);
          validJson = true;
        } catch {
          validJson = false;
        }
        if (validJson) {
          consumedBytes += carryLen;
          onLine(trimmed);
        }
      } else {
        consumedBytes += carryLen;
      }
    }
    return { newOffset: consumedBytes, eof: pos >= size, size, mtimeMs, ioError: false };
  } catch (err) {
    if (budget) {
      budget.incomplete = true;
      budget.reason = `I/O read error (${err instanceof Error ? err.message : "read failed"})`;
    }
    return { newOffset: startOffset, eof: false, size: 0, mtimeMs: 0, ioError: true };
  } finally {
    if (fd !== null) {
      try {
        fs4.closeSync(fd);
      } catch {
      }
    }
  }
}
function resolveToolPath(rawPath, primaryWorkspace) {
  const cleaned = String(rawPath || "").trim().replace(/^["']|["']$/g, "");
  if (!cleaned) return { rawPath: "", resolvedPath: "", basename: "" };
  const isWin = /^[a-zA-Z]:[\\/]/.test(cleaned) || /^[a-zA-Z]:[\\/]/.test(primaryWorkspace);
  const pathImpl = isWin ? path4.win32 : path4.posix;
  let resolved = cleaned;
  if (!pathImpl.isAbsolute(cleaned) && primaryWorkspace) {
    resolved = pathImpl.resolve(primaryWorkspace, cleaned);
  } else {
    resolved = pathImpl.normalize(cleaned);
  }
  const normalized = resolved.replace(/\\/g, "/");
  const basename = path4.posix.basename(normalized);
  return { rawPath: cleaned, resolvedPath: normalized, basename };
}

// src/fts-index.ts
var FTS_STOPWORDS = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "are",
  "was",
  "were",
  "have",
  "has",
  "had",
  "not",
  "but",
  "you",
  "your",
  "our",
  "can",
  "will",
  "all",
  "any",
  "into",
  "about",
  "how",
  "what",
  "when",
  "where",
  "why",
  "which"
]);
function getFtsDbPath(boardsHome = "") {
  return path5.join(resolveBoardsHome(boardsHome), "search-index.db");
}
function openFtsDb(boardsHome = "", createIfMissing = true) {
  if (process.env.AGY_RECALL_FTS === "0") return null;
  const DatabaseSync = getNodeSqliteCtor();
  if (!DatabaseSync) return null;
  const dbPath = getFtsDbPath(boardsHome);
  if (!createIfMissing && !fs5.existsSync(dbPath)) return null;
  try {
    fs5.mkdirSync(path5.dirname(dbPath), { recursive: true, mode: 448 });
    const db = new DatabaseSync(dbPath, { timeout: 1e3 });
    if (typeof db.exec === "function") {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=1000;");
      db.exec(`
        CREATE TABLE IF NOT EXISTS indexed_sessions (
          canonical_id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          client TEXT NOT NULL,
          scope_key TEXT NOT NULL,
          sig TEXT NOT NULL,
          updated_ms INTEGER NOT NULL
        );
        CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
          canonical_id UNINDEXED,
          session_id UNINDEXED,
          source_kind UNINDEXED,
          role UNINDEXED,
          step_index UNINDEXED,
          doc_date UNINDEXED,
          artifact_path UNINDEXED,
          artifact_lines UNINDEXED,
          title,
          body,
          tokenize='porter unicode61'
        );
      `);
    }
    return db;
  } catch {
    return null;
  }
}
function fileSig(filePath) {
  if (!filePath) return "none";
  try {
    const st = fs5.statSync(filePath);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return "missing";
  }
}
function computeSessionIndexSig(entry) {
  const arts = listSessionArtifactFiles(entry.paths.brainDir, { includeMeta: false });
  const artMaxMtime = arts.reduce((m, a) => a.updatedAt > m ? a.updatedAt : m, 0);
  const artTotalSize = arts.reduce((s, a) => s + a.size, 0);
  return [
    fileSig(entry.paths.transcriptPath),
    fileSig(entry.paths.transcriptFullPath),
    fileSig(entry.paths.swarmBoardPath),
    `${arts.length}:${Math.floor(artMaxMtime)}:${artTotalSize}`,
    Math.floor(entry.updatedMs),
    entry.title
  ].join("|");
}
function extractFtsTerms(query) {
  const matches = String(query || "").toLowerCase().match(/[a-z0-9\u3400-\u9fff]+/g);
  if (!matches || matches.length === 0) return [];
  const unique = [];
  for (const tok of matches) {
    if (!unique.includes(tok)) unique.push(tok);
  }
  const filtered = unique.filter((tok) => !FTS_STOPWORDS.has(tok) && tok.length > 1);
  const chosen = filtered.length >= 1 ? filtered : unique;
  return chosen.slice(0, 16);
}
function buildCenteredSnippet(text, terms, radius = 95) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const low = clean.toLowerCase();
  let hitIdx = -1;
  for (const term of terms) {
    const idx = low.indexOf(term);
    if (idx >= 0 && (hitIdx === -1 || idx < hitIdx)) {
      hitIdx = idx;
    } else if (hitIdx === -1 && term.length >= 4) {
      const stem = term.slice(0, Math.max(4, term.length - 2));
      const stemIdx = low.indexOf(stem);
      if (stemIdx >= 0) hitIdx = stemIdx;
    }
  }
  if (hitIdx < 0) {
    return clean.length > radius * 2 ? `${safeSliceChars(clean, radius * 2 - 1)}\u2026` : clean;
  }
  const start = Math.max(0, hitIdx - radius);
  const end = Math.min(clean.length, hitIdx + radius + 35);
  const prefix = start > 0 ? "\u2026" : "";
  const suffix = end < clean.length ? "\u2026" : "";
  let slice = clean.slice(start, end);
  if (slice.length > 0) {
    const firstCode = slice.charCodeAt(0);
    if (firstCode >= 56320 && firstCode <= 57343) {
      slice = slice.slice(1);
    }
  }
  return `${prefix}${safeSliceChars(slice, slice.length)}${suffix}`;
}
function getFtsIndexStats(boardsHome = "") {
  const dbPath = getFtsDbPath(boardsHome);
  const available = process.env.AGY_RECALL_FTS !== "0" && getNodeSqliteCtor() !== null;
  if (!available || !fs5.existsSync(dbPath)) {
    return { available, indexedSessions: 0, sizeBytes: 0 };
  }
  let sizeBytes = 0;
  try {
    sizeBytes = fs5.statSync(dbPath).size;
  } catch {
    sizeBytes = 0;
  }
  const db = openFtsDb(boardsHome, false);
  if (!db) return { available, indexedSessions: 0, sizeBytes };
  try {
    const stmt = db.prepare("SELECT COUNT(*) AS cnt FROM indexed_sessions");
    const row = typeof stmt.get === "function" ? stmt.get() : void 0;
    return {
      available: true,
      indexedSessions: Number(row?.cnt ?? 0),
      sizeBytes
    };
  } catch {
    return { available, indexedSessions: 0, sizeBytes };
  } finally {
    try {
      db.close();
    } catch {
    }
  }
}
function queryFts(db, matchExpr, eligibleIds, scope, limit = 160) {
  const conditions = ["docs_fts MATCH ?"];
  const params = [matchExpr];
  if (scope !== "all") {
    const sourceKind = scope === "artifacts" ? "artifact" : scope;
    conditions.push("source_kind = ?");
    params.push(sourceKind);
  }
  if (eligibleIds.length > 0 && eligibleIds.length <= 400) {
    conditions.push(`canonical_id IN (${eligibleIds.map(() => "?").join(",")})`);
    params.push(...eligibleIds);
  }
  params.push(limit);
  const sql = `
    SELECT canonical_id, session_id, source_kind, role, step_index, doc_date,
           artifact_path, artifact_lines, title, body,
           bm25(docs_fts, 2.0, 1.0) AS bm25_score
    FROM docs_fts
    WHERE ${conditions.join(" AND ")}
    ORDER BY bm25_score ASC
    LIMIT ?
  `;
  const stmt = db.prepare(sql);
  const rows = typeof stmt.all === "function" ? stmt.all(...params) : [];
  return rows.map((r) => ({
    canonical_id: String(r.canonical_id ?? ""),
    session_id: String(r.session_id ?? ""),
    source_kind: String(r.source_kind ?? ""),
    role: String(r.role ?? ""),
    step_index: Number(r.step_index ?? -1),
    doc_date: String(r.doc_date ?? ""),
    artifact_path: String(r.artifact_path ?? ""),
    artifact_lines: Number(r.artifact_lines ?? 0),
    title: String(r.title ?? ""),
    body: String(r.body ?? ""),
    bm25_score: Number(r.bm25_score ?? 0)
  }));
}
function runBm25Search(opts) {
  const terms = extractFtsTerms(opts.query);
  if (terms.length === 0) {
    return {
      text: `No searchable terms in query "${opts.query}".`,
      isError: false
    };
  }
  const db = openFtsDb(opts.boardsHome || "", true);
  if (!db) return null;
  try {
    const budget = createScanBudget(opts.maxScanBytes, opts.maxScanMs);
    const eligibleById = /* @__PURE__ */ new Map();
    for (const s of opts.eligible) eligibleById.set(s.canonicalId, s);
    const eligibleIds = [...eligibleById.keys()];
    const existingSigs = /* @__PURE__ */ new Map();
    const sigStmt = db.prepare("SELECT canonical_id, sig FROM indexed_sessions");
    const sigRows = typeof sigStmt.all === "function" ? sigStmt.all() : [];
    for (const r of sigRows) {
      existingSigs.set(String(r.canonical_id ?? ""), String(r.sig ?? ""));
    }
    const delFtsStmt = db.prepare("DELETE FROM docs_fts WHERE canonical_id = ?");
    const insFtsStmt = db.prepare(`
      INSERT INTO docs_fts (
        canonical_id, session_id, source_kind, role, step_index,
        doc_date, artifact_path, artifact_lines, title, body
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const upsertMetaStmt = db.prepare(`
      INSERT INTO indexed_sessions (canonical_id, session_id, client, scope_key, sig, updated_ms)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(canonical_id) DO UPDATE SET
        session_id = excluded.session_id,
        client = excluded.client,
        scope_key = excluded.scope_key,
        sig = excluded.sig,
        updated_ms = excluded.updated_ms
    `);
    for (const entry of opts.eligible) {
      const sig = computeSessionIndexSig(entry);
      if (existingSigs.get(entry.canonicalId) === sig) continue;
      if (!checkScanBudget(budget)) break;
      budget.sessionsScanned += 1;
      const doc = getSearchableSessionDoc(entry, { includeFullTranscript: true, budget });
      const titleText = `${entry.title} ${entry.preview}`.trim();
      if (typeof db.exec === "function") db.exec("BEGIN");
      try {
        delFtsStmt.run?.(entry.canonicalId);
        if (titleText) {
          insFtsStmt.run?.(
            entry.canonicalId,
            entry.sessionId,
            "title",
            "title",
            -1,
            formatShortDate(entry.updatedMs),
            "",
            0,
            titleText,
            titleText
          );
        }
        for (const msg of doc.messages) {
          insFtsStmt.run?.(
            entry.canonicalId,
            entry.sessionId,
            msg.role,
            msg.role,
            msg.stepIndex,
            msg.date,
            "",
            0,
            entry.title,
            msg.text
          );
        }
        for (const art of doc.artifacts) {
          insFtsStmt.run?.(
            entry.canonicalId,
            entry.sessionId,
            "artifact",
            `artifact:${art.name}`,
            -1,
            formatShortDate(art.updatedAt),
            art.path,
            art.lineCount,
            art.name,
            art.content
          );
        }
        for (const bm of doc.board) {
          insFtsStmt.run?.(
            entry.canonicalId,
            entry.sessionId,
            "swarm",
            `swarm:${bm.agent}`,
            bm.seq,
            bm.date,
            "",
            0,
            entry.title,
            `${bm.agent} ${bm.text}`
          );
        }
        upsertMetaStmt.run?.(
          entry.canonicalId,
          entry.sessionId,
          entry.client,
          formatScopeKey(entry.scopeKey),
          sig,
          Math.floor(entry.updatedMs)
        );
        if (typeof db.exec === "function") db.exec("COMMIT");
      } catch (err) {
        if (typeof db.exec === "function") {
          try {
            db.exec("ROLLBACK");
          } catch {
          }
        }
        throw err;
      }
    }
    const quotedTerms = terms.map((t) => `"${t}"`);
    const andExpr = quotedTerms.join(" ");
    let relaxedOr = false;
    let rows = eligibleIds.length > 0 ? queryFts(db, andExpr, eligibleIds, opts.scope) : [];
    rows = rows.filter((r) => eligibleById.has(r.canonical_id));
    if (rows.length === 0 && terms.length >= 2 && eligibleIds.length > 0) {
      relaxedOr = true;
      const orExpr = quotedTerms.join(" OR ");
      rows = queryFts(db, orExpr, eligibleIds, opts.scope).filter((r) => eligibleById.has(r.canonical_id));
    }
    const incompleteNote = budget.incomplete ? `INCOMPLETE INDEX (${budget.sessionsScanned} re-indexed, ${(budget.bytesRead / (1024 * 1024)).toFixed(1)} MB; ${budget.reason}; narrow with workspace/sinceDays).` : "";
    if (rows.length === 0) {
      const statusLine = incompleteNote ? `
${incompleteNote}` : `
Complete BM25 scan (${opts.eligible.length} eligible session(s), ${opts.coverageLabel}).`;
      return {
        text: `No past conversations matched "${opts.query}" in mode="bm25" (terms: ${terms.join(", ")}; ${opts.scopeDesc}).${statusLine}`,
        isError: false
      };
    }
    const now = Date.now();
    const grouped = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const entry = eligibleById.get(row.canonical_id);
      if (!entry) continue;
      const existing = grouped.get(row.canonical_id);
      if (!existing) {
        grouped.set(row.canonical_id, { entry, bestBm25: row.bm25_score, hits: [row] });
      } else {
        if (row.bm25_score < existing.bestBm25) existing.bestBm25 = row.bm25_score;
        if (existing.hits.length < 3) existing.hits.push(row);
      }
    }
    const ranked = [...grouped.values()].sort((a, b) => {
      const aAge = a.entry.updatedMs > 0 ? Math.max(0, (now - a.entry.updatedMs) / 864e5) : 30;
      const bAge = b.entry.updatedMs > 0 ? Math.max(0, (now - b.entry.updatedMs) / 864e5) : 30;
      const aScore = a.bestBm25 - 0.5 / (1 + aAge / 7);
      const bScore = b.bestBm25 - 0.5 / (1 + bAge / 7);
      return aScore - bScore;
    });
    const top = ranked.slice(0, opts.maxSessions);
    const modeNote = relaxedOr ? "BM25 relaxed OR match" : "BM25 stemmed match";
    const lines = [
      `Search "${opts.query}" \u2014 ${ranked.length} matching conversation(s) (showing top ${top.length}, ${modeNote}, scope=${opts.scope}, ${opts.scopeDesc}):`
    ];
    if (incompleteNote) lines.push(incompleteNote);
    for (const item of top) {
      const e = item.entry;
      const wsName = e.workspaces[0] ? formatWorkspaceLabel(e.workspaces[0]) : "";
      lines.push(
        `
### ${e.shortId} \u2014 ${e.title || "(untitled)"} (${formatShortDate(e.updatedMs)}, ${formatRelativeTime(e.updatedMs, now)}${wsName ? `, ${wsName}` : ""}, bm25=${item.bestBm25.toFixed(2)})`
      );
      lines.push(`ID: ${e.sessionId}`);
      for (const h of item.hits) {
        const stepTag = h.step_index >= 0 ? ` #${h.step_index}` : "";
        const dateTag = h.doc_date ? ` ${h.doc_date}` : "";
        const artMeta = h.artifact_path ? ` (${h.artifact_lines} lines, Path: ${h.artifact_path})` : "";
        lines.push(`- [${h.role}${stepTag}${dateTag}]${artMeta} ${buildCenteredSnippet(h.body, terms)}`);
      }
    }
    return { text: truncateUtf8(lines.join("\n"), opts.maxChars), isError: false };
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
    }
  }
}

// src/playbooks.ts
import crypto3 from "node:crypto";
import fs7 from "node:fs";
import path7 from "node:path";

// src/trace.ts
import fs6 from "node:fs";
import path6 from "node:path";
var MAX_TRACE_CACHE = 48;
var MAX_PERSISTENT_TRACE_ROWS = 500;
var IS_WIN = process.platform === "win32";
function openPersistentTraceCache() {
  if (process.env.AGY_RECALL_TRACE_CACHE === "0") return null;
  const DatabaseSync = getNodeSqliteCtor();
  if (!DatabaseSync) return null;
  try {
    const dbPath = path6.join(resolveBoardsHome(), "trace-cache.db");
    fs6.mkdirSync(path6.dirname(dbPath), { recursive: true, mode: 448 });
    const db = new DatabaseSync(dbPath, { timeout: 1e3 });
    if (typeof db.exec === "function") {
      db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=1000;");
      db.exec(
        "CREATE TABLE IF NOT EXISTS trace_cache (file_path TEXT PRIMARY KEY, size INTEGER NOT NULL, mtime_ms REAL NOT NULL, doc_json TEXT NOT NULL, updated_at INTEGER NOT NULL);"
      );
    }
    return db;
  } catch {
    return null;
  }
}
function readPersistentTraceCache(filePath, size, mtimeMs) {
  const db = openPersistentTraceCache();
  if (!db) return null;
  try {
    const stmt = db.prepare("SELECT doc_json FROM trace_cache WHERE file_path = ? AND size = ? AND mtime_ms = ? LIMIT 1");
    const row = typeof stmt.get === "function" ? stmt.get(filePath, size, mtimeMs) : void 0;
    const raw = row?.doc_json;
    if (typeof raw !== "string" || !raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed.fileEvents) || !Array.isArray(parsed.errorEvents) || !Array.isArray(parsed.passEvents)) {
      return null;
    }
    return {
      fileEvents: parsed.fileEvents,
      errorEvents: parsed.errorEvents,
      passEvents: parsed.passEvents
    };
  } catch {
    return null;
  } finally {
    try {
      db.close();
    } catch {
    }
  }
}
function writePersistentTraceCache(filePath, size, mtimeMs, doc) {
  const db = openPersistentTraceCache();
  if (!db) return;
  try {
    const now = Date.now();
    const upsert = db.prepare(
      "INSERT INTO trace_cache (file_path, size, mtime_ms, doc_json, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(file_path) DO UPDATE SET size = excluded.size, mtime_ms = excluded.mtime_ms, doc_json = excluded.doc_json, updated_at = excluded.updated_at"
    );
    if (typeof upsert.run === "function") {
      upsert.run(filePath, size, mtimeMs, JSON.stringify(doc), now);
    }
    const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM trace_cache");
    const cnt = Number((typeof countRow.get === "function" ? countRow.get()?.cnt : 0) ?? 0);
    if (cnt > MAX_PERSISTENT_TRACE_ROWS) {
      const prune = db.prepare(
        "DELETE FROM trace_cache WHERE file_path IN (SELECT file_path FROM trace_cache ORDER BY updated_at ASC LIMIT ?)"
      );
      if (typeof prune.run === "function") {
        prune.run(cnt - MAX_PERSISTENT_TRACE_ROWS);
      }
    }
  } catch {
  } finally {
    try {
      db.close();
    } catch {
    }
  }
}
var SINGLE_WRITE_TOOLS = /* @__PURE__ */ new Set([
  "edit_file",
  "write_file",
  "replace_file_content",
  "multi_replace_file_content",
  "write_to_file"
]);
var SINGLE_READ_TOOLS = /* @__PURE__ */ new Set(["read_file", "view_file"]);
var agyTraceCache = /* @__PURE__ */ new Map();
function lruPutTrace(key, val) {
  if (agyTraceCache.has(key)) agyTraceCache.delete(key);
  agyTraceCache.set(key, val);
  while (agyTraceCache.size > MAX_TRACE_CACHE) {
    const first = agyTraceCache.keys().next().value;
    if (first === void 0) break;
    agyTraceCache.delete(first);
  }
}
function unwrapArgValue(v) {
  if (typeof v !== "string") return v;
  const trimmed = v.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("[") && trimmed.endsWith("]") || trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return v;
    }
  }
  return v;
}
function parseArgsRecord(raw) {
  let obj = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw;
  } else if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      obj = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    out[k] = unwrapArgValue(v);
  }
  return out;
}
function extractFileToolPaths(toolName, args) {
  const low = toolName.toLowerCase();
  const out = [];
  const cwd = typeof args.cwd === "string" ? args.cwd.trim() : "";
  const pushPath = (raw, isWrite) => {
    if (typeof raw !== "string" || !raw.trim()) return;
    const val = raw.trim();
    const joined = cwd && !path6.isAbsolute(val) && !/^[a-zA-Z]:[\\/]/.test(val) ? path6.posix.join(cwd.replace(/\\/g, "/"), val) : val;
    out.push({ path: joined, isWrite });
  };
  if (SINGLE_WRITE_TOOLS.has(low)) {
    pushPath(args.Path ?? args.TargetFile ?? args.path, true);
    return out;
  }
  if (low === "apply_edits" || low.endsWith("_apply_edits")) {
    if (Array.isArray(args.edits)) {
      for (const e of args.edits) {
        if (e && typeof e === "object") pushPath(e.path, true);
      }
    }
    return out;
  }
  if (SINGLE_READ_TOOLS.has(low)) {
    pushPath(args.Path ?? args.AbsolutePath ?? args.path, false);
    return out;
  }
  if (low === "quick_outline" || low.endsWith("_quick_outline")) {
    if (Array.isArray(args.paths)) {
      for (const p of args.paths) pushPath(p, false);
    }
    return out;
  }
  if (low === "read_slices" || low.endsWith("_read_slices")) {
    if (Array.isArray(args.outlines)) {
      for (const p of args.outlines) pushPath(p, false);
    }
    if (Array.isArray(args.slices)) {
      for (const s of args.slices) {
        if (s && typeof s === "object") pushPath(s.path, false);
      }
    }
    return out;
  }
  return out;
}
function stripTimestampHeader(text) {
  return text.replace(/^(?:(?:Created At|Completed At):\s*[^\n]+\n?)+/gi, "").replace(/\s+/g, " ").trim();
}
function isLikelyToolResponse(rawGeneric) {
  if (!rawGeneric.trim()) return false;
  if (/^(?:Created At|Completed At):/i.test(rawGeneric)) return true;
  if (/^(?:Made \d+ replacement|Created file\.|Appended to file\.|Overwrote file\.|Showing lines |Command exited with code|The tool's output was truncated|Successfully |Encountered error in tool execution|Error:|Applied \d+ edit)/i.test(
    rawGeneric.trim()
  )) {
    return true;
  }
  if (/^<(?:SYSTEM_MESSAGE|USER_REQUEST|CONTEXT_SUMMARY)/i.test(rawGeneric.trim())) return false;
  return true;
}
function parseGenericOutcome(content) {
  const cleaned = stripTimestampHeader(content);
  if (!cleaned) {
    return { status: "unverified", exitCode: null, snippet: "" };
  }
  const exitMatch = /Command exited with code\s*(-?\d+)/i.exec(cleaned);
  if (exitMatch) {
    const code = Number(exitMatch[1]);
    if (Number.isFinite(code) && code !== 0) {
      return { status: "failed", exitCode: code, snippet: cleaned.slice(0, 260) };
    }
    if (code === 0) {
      return { status: "succeeded", exitCode: 0, snippet: "" };
    }
  }
  if (/Encountered error in tool execution|Partial edit applied|\[FAIL\b|ERR_ASSERTION|\bTarget (?:string |text )?not found\b|\bFile already exists\b|\bPermission denied\b|^Error:/i.test(
    cleaned
  )) {
    return { status: "failed", exitCode: null, snippet: cleaned.slice(0, 260) };
  }
  if (/^(?:Made \d+ replacement|Created file\.|Appended to file\.|Overwrote file\.|Successfully (?:edited|wrote|created|applied)|Applied \d+ edit|Edited \d+ file|All \d+ edit|OK\b)/i.test(
    cleaned
  ) || /\b(?:applied|edited|created)\s+\d+\s+file/i.test(cleaned)) {
    return { status: "succeeded", exitCode: null, snippet: "" };
  }
  return { status: "unverified", exitCode: null, snippet: "" };
}
function buildFullCommandKey(cmdLine, cwd) {
  const compactCmd = String(cmdLine || "").replace(/\s+/g, " ").trim();
  const compactCwd = String(cwd || "").replace(/\\/g, "/").replace(/\/+$/, "").trim();
  return compactCwd ? `${compactCwd}::${compactCmd}` : compactCmd;
}
function pickMatchingPendingCall(batch, cleanedOutput) {
  if (batch.length === 0) return void 0;
  if (batch.length === 1) return batch.shift();
  const editPathMatch = /Made \d+ replacement(?:s)? in ([^\s]+)\s+starting at/i.exec(cleanedOutput);
  if (editPathMatch?.[1]) {
    const outPath = editPathMatch[1].replace(/\\/g, "/");
    const idx = batch.findIndex((c) => {
      const p = String(c.args.Path ?? c.args.TargetFile ?? c.args.path ?? "").replace(/\\/g, "/");
      return p && (p === outPath || outPath.endsWith(`/${p}`) || p.endsWith(`/${outPath}`));
    });
    if (idx >= 0) {
      return batch.splice(idx, 1)[0];
    }
  }
  return batch.shift();
}
function extractSessionTraceDoc(entry, budget) {
  const filePath = entry.paths.transcriptPath;
  let st;
  try {
    st = fs6.statSync(filePath);
  } catch (err) {
    if (budget) {
      budget.incomplete = true;
      budget.reason = `transcript stat error (${err instanceof Error ? err.message : "stat failed"})`;
    }
    return { fileEvents: [], errorEvents: [], passEvents: [] };
  }
  const cached = agyTraceCache.get(filePath);
  let state;
  let startOffset = 0;
  const canReuseExact = cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs;
  const canResumeAppend = cached && cached.eof && cached.size < st.size;
  if (canReuseExact && cached.eof) {
    return cached.state.doc;
  }
  if (!cached) {
    const diskDoc = readPersistentTraceCache(filePath, st.size, st.mtimeMs);
    if (diskDoc) {
      lruPutTrace(filePath, {
        offset: st.size,
        eof: true,
        mtimeMs: st.mtimeMs,
        size: st.size,
        state: {
          doc: diskDoc,
          lastUser: "",
          lastAssistant: "",
          pendingBatch: []
        }
      });
      return diskDoc;
    }
  }
  if (canReuseExact && !cached.eof) {
    state = cached.state;
    startOffset = cached.offset;
  } else if (canResumeAppend) {
    state = cached.state;
    startOffset = cached.offset;
  } else {
    state = {
      doc: { fileEvents: [], errorEvents: [], passEvents: [] },
      lastUser: "",
      lastAssistant: "",
      pendingBatch: []
    };
  }
  const primaryWs = entry.workspaces[0] || "";
  const flushNextWithOutcome = (resultStepIndex, genericContent) => {
    if (state.pendingBatch.length === 0) return;
    if (!isLikelyToolResponse(genericContent)) return;
    const cleaned = stripTimestampHeader(genericContent);
    const call = pickMatchingPendingCall(state.pendingBatch, cleaned);
    if (!call) return;
    const outcome = parseGenericOutcome(genericContent);
    const pathHits = extractFileToolPaths(call.name, call.args);
    for (const ph of pathHits) {
      const norm = resolveToolPath(ph.path, primaryWs);
      if (!norm.resolvedPath) continue;
      if (norm.resolvedPath.includes("/.gemini/")) continue;
      const fileOutcome = ph.isWrite ? outcome.status === "failed" ? "write_failed" : outcome.status === "succeeded" ? "write_succeeded" : "write_unverified" : "read";
      state.doc.fileEvents.push({
        stepIndex: call.stepIndex,
        date: call.date,
        toolName: call.name,
        rawPath: norm.rawPath,
        resolvedPath: norm.resolvedPath,
        basename: norm.basename,
        outcome: fileOutcome,
        userPrompt: state.lastUser.slice(0, 140),
        assistantSnippet: state.lastAssistant.slice(0, 180)
      });
    }
    const cmdLine = String(call.args.CommandLine || call.args.command || "").trim();
    const cmdCwd = String(call.args.Cwd || call.args.cwd || primaryWs || "").trim();
    const lowName = call.name.toLowerCase();
    const isCmd = lowName === "run_command" || lowName.endsWith("_run_checks");
    const invocation = cmdLine ? cmdLine.split(/\r?\n/)[0].slice(0, 160) : pathHits[0] ? `${call.name} ${pathHits[0].path}` : call.name;
    const cmdKey = cmdLine ? buildFullCommandKey(cmdLine, cmdCwd) : `${lowName}:${pathHits[0]?.path || ""}`;
    if (outcome.status === "failed") {
      state.doc.errorEvents.push({
        stepIndex: call.stepIndex,
        resultStepIndex,
        date: call.date,
        toolName: call.name,
        invocation,
        errorSnippet: outcome.snippet,
        exitCode: outcome.exitCode,
        commandKey: cmdKey,
        userPrompt: state.lastUser.slice(0, 140)
      });
    } else if (isCmd && outcome.status === "succeeded" && outcome.exitCode === 0) {
      state.doc.passEvents.push({
        stepIndex: call.stepIndex,
        date: call.date,
        toolName: call.name,
        invocation,
        commandKey: cmdKey
      });
    }
  };
  const res = streamJsonlFromOffset(
    filePath,
    startOffset,
    (line) => {
      let step;
      try {
        step = JSON.parse(line);
      } catch {
        return;
      }
      const stepIdx = typeof step.step_index === "number" ? step.step_index : -1;
      const date = formatShortDate(parseAgyTimestamp(step.created_at));
      if (step.type === "USER_INPUT") {
        state.pendingBatch.length = 0;
        const cleaned = cleanUserRequestText(typeof step.content === "string" ? step.content : "");
        if (cleaned) state.lastUser = cleaned.replace(/\s+/g, " ").trim();
        return;
      }
      if (step.type === "PLANNER_RESPONSE") {
        state.pendingBatch.length = 0;
        const txt = typeof step.content === "string" ? step.content.trim() : "";
        if (txt) {
          state.lastAssistant = txt.replace(/\s+/g, " ").trim();
          for (let i = state.doc.fileEvents.length - 1; i >= 0 && i >= state.doc.fileEvents.length - 8; i -= 1) {
            const ev = state.doc.fileEvents[i];
            if (!ev.assistantSnippet && ev.userPrompt === state.lastUser.slice(0, 140)) {
              ev.assistantSnippet = state.lastAssistant.slice(0, 180);
            }
          }
        }
        if (Array.isArray(step.tool_calls) && step.tool_calls.length > 0) {
          for (const tc of step.tool_calls) {
            if (!tc?.name) continue;
            state.pendingBatch.push({
              stepIndex: stepIdx,
              date,
              name: tc.name,
              args: parseArgsRecord(tc.arguments ?? tc.args)
            });
          }
        }
        return;
      }
      if (step.type === "GENERIC") {
        const content = typeof step.content === "string" ? step.content : "";
        flushNextWithOutcome(stepIdx, content);
      }
    },
    budget
  );
  if (!res.ioError) {
    lruPutTrace(filePath, {
      offset: res.newOffset,
      eof: res.eof,
      mtimeMs: res.mtimeMs,
      size: res.size,
      state
    });
    if (res.eof) {
      writePersistentTraceCache(filePath, res.size, res.mtimeMs, state.doc);
    }
  }
  return state.doc;
}
function normalizeForMatch(p) {
  const norm = p.replace(/\\/g, "/").replace(/\/+$/, "");
  return IS_WIN ? norm.toLowerCase() : norm;
}
function matchesTargetFile(ev, queryNorm, isBasenameQuery) {
  const resNorm = normalizeForMatch(ev.resolvedPath);
  const baseNorm = IS_WIN ? ev.basename.toLowerCase() : ev.basename;
  if (isBasenameQuery) {
    return baseNorm === queryNorm || resNorm.endsWith(`/${queryNorm}`);
  }
  return resNorm === queryNorm || resNorm.endsWith(`/${queryNorm}`);
}
function runFileHistorySearch(opts) {
  const { eligible, query, coverageLabel, maxSessions, maxChars } = opts;
  const cleanQuery = String(query || "").trim().replace(/\\/g, "/").replace(/^["']|["']$/g, "");
  if (!cleanQuery) {
    return { text: "Error: query (file path or filename) is required for mode='file_history'.", isError: true };
  }
  const queryNorm = normalizeForMatch(cleanQuery);
  const isBasenameQuery = !queryNorm.includes("/");
  const budget = createScanBudget(opts.maxScanBytes, opts.maxScanMs);
  const now = Date.now();
  const hits = [];
  const distinctPaths = /* @__PURE__ */ new Map();
  for (const entry of eligible) {
    if (!checkScanBudget(budget)) break;
    budget.sessionsScanned += 1;
    const doc = extractSessionTraceDoc(entry, budget);
    const matched = doc.fileEvents.filter((ev) => matchesTargetFile(ev, queryNorm, isBasenameQuery));
    if (matched.length === 0) continue;
    const writes = [];
    const failedWrites = [];
    const unverifiedWrites = [];
    const reads = [];
    const resolvedPaths = /* @__PURE__ */ new Set();
    for (const ev of matched) {
      resolvedPaths.add(ev.resolvedPath);
      const stat = distinctPaths.get(ev.resolvedPath) || { sessions: /* @__PURE__ */ new Set(), writes: 0, reads: 0 };
      stat.sessions.add(entry.canonicalId);
      if (ev.outcome === "write_succeeded") {
        writes.push(ev);
        stat.writes += 1;
      } else if (ev.outcome === "write_failed") {
        failedWrites.push(ev);
      } else if (ev.outcome === "write_unverified") {
        unverifiedWrites.push(ev);
      } else {
        reads.push(ev);
        stat.reads += 1;
      }
      distinctPaths.set(ev.resolvedPath, stat);
    }
    hits.push({ entry, writes, failedWrites, unverifiedWrites, reads, resolvedPaths });
  }
  const coverageBanner = budget.incomplete ? `INCOMPLETE SCAN (${budget.sessionsScanned}/${eligible.length} sessions, ${(budget.bytesRead / (1024 * 1024)).toFixed(1)} MB; ${budget.reason}; narrow with workspace/sinceDays \u2014 do NOT treat 0-match as authoritative).` : `Complete scan: ${budget.sessionsScanned}/${eligible.length} sessions (${coverageLabel}).`;
  if (hits.length === 0) {
    return {
      text: `No file tool history matched "${cleanQuery}".
${coverageBanner}`,
      isError: false
    };
  }
  hits.sort((a, b) => {
    const aRank = a.writes.length > 0 ? 2 : a.unverifiedWrites.length > 0 ? 1 : 0;
    const bRank = b.writes.length > 0 ? 2 : b.unverifiedWrites.length > 0 ? 1 : 0;
    if (bRank !== aRank) return bRank - aRank;
    return b.entry.updatedMs - a.entry.updatedMs;
  });
  const lines = [
    `File history for "${cleanQuery}" \u2014 ${hits.length} session(s) (showing top ${Math.min(hits.length, maxSessions)}):`,
    coverageBanner
  ];
  if (isBasenameQuery && distinctPaths.size > 1) {
    lines.push(
      `
Disambiguation: "${cleanQuery}" matched ${distinctPaths.size} distinct resolved paths (pass a relative/full path to narrow):`
    );
    const rankedPaths = [...distinctPaths.entries()].sort(
      (a, b) => b[1].writes - a[1].writes || b[1].sessions.size - a[1].sessions.size
    );
    for (const [rp, info] of rankedPaths.slice(0, 6)) {
      lines.push(`- ${rp} (${info.sessions.size} session(s), ${info.writes} write_succeeded, ${info.reads} read)`);
    }
  }
  for (const h of hits.slice(0, maxSessions)) {
    const e = h.entry;
    const wsName = e.workspaces[0] ? formatWorkspaceLabel(e.workspaces[0]) : "";
    lines.push(
      `
### ${e.shortId} \u2014 ${e.title || "(untitled)"} (${formatShortDate(e.updatedMs)}, ${formatRelativeTime(e.updatedMs, now)}${wsName ? `, ${wsName}` : ""})`
    );
    lines.push(`ID: ${e.sessionId}`);
    lines.push(`Paths: ${[...h.resolvedPaths].slice(0, 3).join(", ")}`);
    const unvPart = h.unverifiedWrites.length > 0 ? `, ${h.unverifiedWrites.length} write_unverified` : "";
    lines.push(
      `Actions: ${h.writes.length} write_succeeded, ${h.failedWrites.length} write_failed${unvPart}, ${h.reads.length} read`
    );
    const exemplar = h.writes[h.writes.length - 1] || h.unverifiedWrites[0] || h.failedWrites[0] || h.reads[0];
    const steps = [...new Set([...h.writes, ...h.unverifiedWrites, ...h.failedWrites].map((x) => `#${x.stepIndex}`))].slice(-6);
    if (steps.length > 0) {
      lines.push(
        `Write steps: ${steps.join(", ")} (use read_session(sessionId="${e.shortId}", mode="turns", startStep, endStep) for verbatim context)`
      );
    } else {
      const rSteps = [...new Set(h.reads.map((x) => `#${x.stepIndex}`))].slice(-4);
      lines.push(`Read steps: ${rSteps.join(", ")}`);
    }
    if (exemplar.userPrompt) {
      lines.push(`- [user intent @#${exemplar.stepIndex}] ${exemplar.userPrompt}`);
    }
    if (exemplar.assistantSnippet) {
      lines.push(`- [turn summary] ${exemplar.assistantSnippet}`);
    }
  }
  return { text: truncateUtf8(lines.join("\n"), maxChars), isError: false };
}
function runErrorHistorySearch(opts) {
  const { eligible, query, coverageLabel, maxSessions, maxChars } = opts;
  const terms = parseQueryTokens(query);
  if (terms.length === 0) {
    return { text: "Error: query (error pattern or command keyword) is required for mode='error_history'.", isError: true };
  }
  const budget = createScanBudget(opts.maxScanBytes, opts.maxScanMs);
  const now = Date.now();
  const hits = [];
  for (const entry of eligible) {
    if (!checkScanBudget(budget)) break;
    budget.sessionsScanned += 1;
    const doc = extractSessionTraceDoc(entry, budget);
    if (doc.errorEvents.length === 0) continue;
    const matchedItems = [];
    for (const err of doc.errorEvents) {
      const hay = `${err.toolName} ${err.invocation} ${err.errorSnippet} ${err.userPrompt}`.toLowerCase();
      if (!terms.every((t) => hay.includes(t))) continue;
      const subsequentWrites = doc.fileEvents.filter((f) => f.outcome === "write_succeeded" && f.stepIndex > err.stepIndex).slice(0, 5);
      const matchingPass = doc.passEvents.find((p) => p.stepIndex > err.stepIndex && p.commandKey === err.commandKey) || null;
      matchedItems.push({ err, subsequentWrites, matchingPass });
    }
    if (matchedItems.length > 0) {
      hits.push({ entry, items: matchedItems.slice(-3) });
    }
  }
  const coverageBanner = budget.incomplete ? `INCOMPLETE SCAN (${budget.sessionsScanned}/${eligible.length} sessions, ${(budget.bytesRead / (1024 * 1024)).toFixed(1)} MB; ${budget.reason}; narrow with workspace/sinceDays \u2014 do NOT treat 0-match as authoritative).` : `Complete scan: ${budget.sessionsScanned}/${eligible.length} sessions (${coverageLabel}).`;
  if (hits.length === 0) {
    return {
      text: `No failed tool/command history matched "${query}".
${coverageBanner}`,
      isError: false
    };
  }
  hits.sort((a, b) => b.entry.updatedMs - a.entry.updatedMs);
  const lines = [
    `Error history for "${query}" \u2014 ${hits.length} session(s) (showing top ${Math.min(hits.length, maxSessions)}):`,
    coverageBanner
  ];
  for (const h of hits.slice(0, maxSessions)) {
    const e = h.entry;
    const wsName = e.workspaces[0] ? formatWorkspaceLabel(e.workspaces[0]) : "";
    lines.push(
      `
### ${e.shortId} \u2014 ${e.title || "(untitled)"} (${formatShortDate(e.updatedMs)}, ${formatRelativeTime(e.updatedMs, now)}${wsName ? `, ${wsName}` : ""})`
    );
    lines.push(`ID: ${e.sessionId}`);
    for (const item of h.items) {
      const exitTag = item.err.exitCode !== null ? ` exit=${item.err.exitCode}` : "";
      lines.push(`- [failing invocation #${item.err.stepIndex}\u2192#${item.err.resultStepIndex}${exitTag}] ${item.err.invocation}`);
      lines.push(`  Error: ${item.err.errorSnippet}`);
      if (item.subsequentWrites.length > 0) {
        const writeList = item.subsequentWrites.map((w) => `${w.rawPath} (#${w.stepIndex})`).join(", ");
        lines.push(`  Subsequent edits in session (candidate changes, not proven sole cause): ${writeList}`);
      } else {
        lines.push("  Subsequent edits in session: none observed");
      }
      if (item.matchingPass) {
        lines.push(`  Later matching rerun: PASSED at #${item.matchingPass.stepIndex} (${item.matchingPass.invocation})`);
      } else {
        lines.push("  Later matching rerun: UNRESOLVED (no exact matching exit-0 rerun observed in this session)");
      }
    }
  }
  return { text: truncateUtf8(lines.join("\n"), maxChars), isError: false };
}

// src/playbooks.ts
function getDismissedPath(boardsHome = "") {
  return path7.join(resolveBoardsHome(boardsHome), "dismissed-playbooks.json");
}
function loadDismissedPlaybooks(boardsHome = "") {
  const filePath = getDismissedPath(boardsHome);
  try {
    if (!fs7.existsSync(filePath)) return /* @__PURE__ */ new Set();
    const parsed = JSON.parse(fs7.readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) return /* @__PURE__ */ new Set();
    const out = /* @__PURE__ */ new Set();
    for (const item of parsed) {
      if (typeof item === "string" && item.trim()) out.add(item.trim());
    }
    return out;
  } catch {
    return /* @__PURE__ */ new Set();
  }
}
function dismissPlaybookCandidates(candidateIds, boardsHome = "") {
  const dismissed = loadDismissedPlaybooks(boardsHome);
  const valid = candidateIds.map((id) => String(id || "").trim()).filter(Boolean);
  if (valid.length === 0) return dismissed;
  for (const id of valid) dismissed.add(id);
  const filePath = getDismissedPath(boardsHome);
  const dir = path7.dirname(filePath);
  fs7.mkdirSync(dir, { recursive: true, mode: 448 });
  const tmpPath = path7.join(dir, `.dismissed-playbooks.tmp.${process.pid}.${crypto3.randomBytes(6).toString("hex")}`);
  let fd = null;
  try {
    fd = fs7.openSync(tmpPath, "wx", 384);
    fs7.writeFileSync(fd, `${JSON.stringify([...dismissed].sort(), null, 2)}
`, "utf8");
    fs7.fsyncSync(fd);
    fs7.closeSync(fd);
    fd = null;
    fs7.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs7.closeSync(fd);
      } catch {
      }
    }
    try {
      if (fs7.existsSync(tmpPath)) fs7.unlinkSync(tmpPath);
    } catch {
    }
    throw err;
  }
  return dismissed;
}
function normalizeErrorSignature(snippet) {
  return String(snippet || "").toLowerCase().replace(/\b[0-9a-f]{7,64}\b/g, "<hex>").replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?/g, "<ts>").replace(/:\d+(?::\d+)?\b/g, ":<n>").replace(/\b\d+\b/g, "<n>").replace(/\s+/g, " ").trim().slice(0, 120);
}
function buildSuggestedKey(invocation, id) {
  const cleaned = String(invocation || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48).replace(/-+$/g, "");
  const cmdSlug = cleaned || "fix";
  const key = `playbook-${cmdSlug}-${id.slice(0, 4)}`;
  return key.slice(0, 64).replace(/[^a-z0-9._-]+/g, "-").replace(/-+$/g, "");
}
function buildSuggestedTitle(invocation) {
  const short = String(invocation || "").trim().replace(/\s+/g, " ").slice(0, 56);
  return short ? `Fix: ${short}` : "Verified Fix Playbook";
}
function buildSuggestedBody(opts) {
  const fileLine = opts.editedFiles.length > 0 ? opts.editedFiles.map((f) => `\`${f}\``).join(", ") : "(command/config adjustment)";
  return [
    `**Trigger:** \`${opts.invocation}\` \u2014 \`${opts.errorSnippet.slice(0, 200)}\``,
    "",
    "**Verified fix:**",
    `- Files updated: ${fileLine}`,
    `- Re-ran \`${opts.invocation}\` \u2192 passed (exit 0)`,
    "",
    `**Source:** session \`${opts.shortId}\` (step \`#${opts.stepIndex}\`)`
  ].join("\n");
}
function minePlaybookCandidates(opts) {
  const boardsHome = opts.boardsHome || "";
  const maxSessions = opts.maxSessions ?? 30;
  const maxCandidates = opts.maxCandidates ?? 12;
  const maxScanMs = opts.maxScanMs ?? 1200;
  const dismissed = loadDismissedPlaybooks(boardsHome);
  const dismissedCount = dismissed.size;
  const recentSessions = opts.catalog.filter((s) => !s.isChild).sort((a, b) => b.updatedMs - a.updatedMs).slice(0, maxSessions);
  const budget = createScanBudget(void 0, maxScanMs);
  const clustered = /* @__PURE__ */ new Map();
  for (const entry of recentSessions) {
    if (Date.now() - budget.startedAtMs > budget.maxScanMs) break;
    const doc = extractSessionTraceDoc(entry, budget);
    if (doc.errorEvents.length === 0 || doc.passEvents.length === 0) continue;
    const rawScopeKey = entry.scopeKey.kind !== "unresolved" ? formatScopeKey(entry.scopeKey) : "global";
    const scopeLabel = opts.scopeLabels.get(rawScopeKey) || (rawScopeKey === "global" ? "Global" : rawScopeKey);
    for (const err of doc.errorEvents) {
      const pass = doc.passEvents.find((p) => p.stepIndex > err.stepIndex && p.commandKey === err.commandKey);
      if (!pass) continue;
      const sigHash = crypto3.createHash("sha256").update(`${err.commandKey}
${normalizeErrorSignature(err.errorSnippet)}`).digest("hex").slice(0, 12);
      if (dismissed.has(sigHash)) continue;
      const suggestedKey = buildSuggestedKey(err.invocation, sigHash);
      if (opts.savedPlaybookKeys.has(suggestedKey)) continue;
      const editedFiles = [];
      const seenFiles = /* @__PURE__ */ new Set();
      for (const f of doc.fileEvents) {
        if (f.outcome !== "write_succeeded") continue;
        if (f.stepIndex <= err.stepIndex || f.stepIndex > pass.stepIndex) continue;
        const label = f.basename || f.rawPath;
        if (!label || seenFiles.has(label)) continue;
        seenFiles.add(label);
        editedFiles.push(label);
        if (editedFiles.length >= 6) break;
      }
      const existing = clustered.get(sigHash);
      if (existing) {
        existing.occurrences += 1;
        if (entry.updatedMs > existing.updatedMs) {
          existing.updatedMs = entry.updatedMs;
          existing.sessionId = entry.sessionId;
          existing.shortId = entry.shortId;
          existing.stepIndex = err.stepIndex;
          if (editedFiles.length > 0) {
            existing.editedFiles = editedFiles;
            existing.suggestedBody = buildSuggestedBody({
              invocation: existing.invocation,
              errorSnippet: existing.errorSnippet,
              editedFiles,
              shortId: entry.shortId,
              stepIndex: err.stepIndex
            });
          }
        }
        continue;
      }
      const cleanInvocation = err.invocation.trim().slice(0, 140);
      const cleanSnippet = err.errorSnippet.trim().replace(/\s+/g, " ").slice(0, 220);
      clustered.set(sigHash, {
        id: sigHash,
        suggestedKey,
        suggestedTitle: buildSuggestedTitle(cleanInvocation),
        trigger: `${cleanInvocation} \u2014 ${cleanSnippet}`.slice(0, 180),
        errorSnippet: cleanSnippet,
        invocation: cleanInvocation,
        editedFiles,
        suggestedBody: buildSuggestedBody({
          invocation: cleanInvocation,
          errorSnippet: cleanSnippet,
          editedFiles,
          shortId: entry.shortId,
          stepIndex: err.stepIndex
        }),
        scopeKey: rawScopeKey,
        scopeLabel,
        occurrences: 1,
        sessionId: entry.sessionId,
        shortId: entry.shortId,
        stepIndex: err.stepIndex,
        updatedMs: entry.updatedMs
      });
    }
  }
  const allSorted = [...clustered.values()].sort(
    (a, b) => b.occurrences - a.occurrences || b.updatedMs - a.updatedMs
  );
  const totalCandidates = allSorted.length;
  const candidates = allSorted.slice(0, maxCandidates);
  return { candidates, totalCandidates, dismissedCount };
}

// src/snapshot.ts
var INLINE_BOARD_BYTE_CAP = 1536;
var RECENT_SIBLING_WINDOW_MS = 7 * 24 * 3600 * 1e3;

// src/telemetry.ts
import crypto4 from "node:crypto";
import fs8 from "node:fs";
import path8 from "node:path";
var MAX_TELEMETRY_FILE_BYTES = 2 * 1024 * 1024;
var KEEP_LINES_ON_ROTATE = 2e3;
var BLACKBOARD_HIT_SAVED_TOKENS = 2e3;
function estimateTokens(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / 4);
}
function getTelemetryFilePath(boardsHome = "") {
  return path8.join(resolveBoardsHome(boardsHome), "telemetry.jsonl");
}
function rotateTelemetryIfNeeded(filePath) {
  let st;
  try {
    st = fs8.statSync(filePath);
  } catch {
    return;
  }
  if (st.size <= MAX_TELEMETRY_FILE_BYTES) return;
  const raw = fs8.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const kept = lines.slice(-KEEP_LINES_ON_ROTATE);
  const tmpPath = path8.join(
    path8.dirname(filePath),
    `.telemetry.tmp.${process.pid}.${crypto4.randomBytes(6).toString("hex")}`
  );
  let fd = null;
  try {
    fd = fs8.openSync(tmpPath, "wx", 384);
    fs8.writeFileSync(fd, kept.length > 0 ? `${kept.join("\n")}
` : "", "utf8");
    fs8.fsyncSync(fd);
    fs8.closeSync(fd);
    fd = null;
    fs8.renameSync(tmpPath, filePath);
  } catch {
    if (fd !== null) {
      try {
        fs8.closeSync(fd);
      } catch {
      }
    }
    try {
      if (fs8.existsSync(tmpPath)) fs8.unlinkSync(tmpPath);
    } catch {
    }
  }
}
function recordTelemetryEvent(event, boardsHome = "") {
  if (process.env.AGY_RECALL_TELEMETRY === "0" || process.env.AGY_MEMORY_TELEMETRY === "0") return;
  try {
    const filePath = getTelemetryFilePath(boardsHome);
    const dir = path8.dirname(filePath);
    fs8.mkdirSync(dir, { recursive: true, mode: 448 });
    rotateTelemetryIfNeeded(filePath);
    const line = `${JSON.stringify(event)}
`;
    const fd = fs8.openSync(filePath, "a", 384);
    try {
      fs8.writeFileSync(fd, line, "utf8");
    } finally {
      fs8.closeSync(fd);
    }
  } catch {
  }
}
function readTelemetryEvents(boardsHome = "", limit = 500) {
  const filePath = getTelemetryFilePath(boardsHome);
  let raw;
  try {
    raw = fs8.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const lines = raw.split(/\r?\n/);
  const events = [];
  for (let i = lines.length - 1; i >= 0 && events.length < limit; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      if (typeof parsed.ts !== "string" || parsed.kind !== "hook" && parsed.kind !== "tool" || typeof parsed.name !== "string") {
        continue;
      }
      events.push({
        ts: parsed.ts,
        kind: parsed.kind,
        name: parsed.name,
        scope: typeof parsed.scope === "string" ? parsed.scope : "",
        durationMs: Number.isFinite(Number(parsed.durationMs)) ? Number(parsed.durationMs) : 0,
        bytes: Number.isFinite(Number(parsed.bytes)) ? Number(parsed.bytes) : 0,
        estTokens: Number.isFinite(Number(parsed.estTokens)) ? Number(parsed.estTokens) : 0,
        ...typeof parsed.rawBytes === "number" && Number.isFinite(parsed.rawBytes) && parsed.rawBytes >= 0 ? { rawBytes: parsed.rawBytes } : {},
        ...typeof parsed.savedEstTokens === "number" && Number.isFinite(parsed.savedEstTokens) && parsed.savedEstTokens >= 0 ? { savedEstTokens: parsed.savedEstTokens } : {},
        isError: Boolean(parsed.isError),
        ...parsed.incomplete !== void 0 ? { incomplete: Boolean(parsed.incomplete) } : {},
        ...typeof parsed.boardMode === "string" ? { boardMode: parsed.boardMode } : {},
        ...typeof parsed.entryCount === "number" ? { entryCount: parsed.entryCount } : {},
        ...typeof parsed.queryPreview === "string" ? { queryPreview: parsed.queryPreview } : {}
      });
    } catch {
    }
  }
  events.reverse();
  return events;
}
function clearTelemetryEvents(boardsHome = "") {
  const filePath = getTelemetryFilePath(boardsHome);
  try {
    if (fs8.existsSync(filePath)) {
      fs8.unlinkSync(filePath);
    }
  } catch {
  }
}
function round1(val) {
  return Math.round(val * 10) / 10;
}
function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p / 100 * sorted.length) - 1));
  return sorted[idx] ?? 0;
}
function computeLatencyStats(durations) {
  if (durations.length === 0) {
    return { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avgMs: round1(sum / sorted.length),
    p50Ms: round1(percentile(sorted, 50)),
    p95Ms: round1(percentile(sorted, 95)),
    maxMs: round1(sorted[sorted.length - 1] ?? 0)
  };
}
function summarizeTelemetry(events, now = Date.now()) {
  const hookDurations = [];
  const toolDurations = [];
  const toolBuckets = /* @__PURE__ */ new Map();
  const dayBuckets = /* @__PURE__ */ new Map();
  const dayKeys = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now - i * 24 * 3600 * 1e3);
    const key = d.toISOString().slice(0, 10);
    dayKeys.push(key);
    dayBuckets.set(key, { calls: 0, estTokens: 0, savedEstTokens: 0 });
  }
  const todayKey = dayKeys[dayKeys.length - 1] ?? "";
  const cutoff24h = now - 24 * 3600 * 1e3;
  let hookEstTokens = 0;
  let toolEstTokens = 0;
  let todayEstTokens = 0;
  let totalSavedEstTokens = 0;
  let todaySavedEstTokens = 0;
  let totalHits = 0;
  let todayHits = 0;
  let totalRawBytes = 0;
  let archiveHitCount = 0;
  let archiveSentTokens = 0;
  let archiveDistillationTokens = 0;
  let archiveRawBytes = 0;
  let blackboardHitCount = 0;
  let blackboardHitTokens = 0;
  let errorCount = 0;
  let incompleteCount = 0;
  for (const ev of events) {
    if (ev.isError) errorCount += 1;
    if (ev.incomplete) incompleteCount += 1;
    if (ev.kind === "hook") {
      hookDurations.push(ev.durationMs);
      hookEstTokens += ev.estTokens;
    } else {
      toolDurations.push(ev.durationMs);
      toolEstTokens += ev.estTokens;
    }
    const isArchiveHit = !ev.isError && (ev.name === "search_sessions" || ev.name === "read_session") && typeof ev.rawBytes === "number" && ev.rawBytes > 0;
    if (isArchiveHit) {
      archiveHitCount += 1;
      archiveSentTokens += ev.estTokens;
    }
    if (typeof ev.rawBytes === "number" && ev.rawBytes > 0) {
      totalRawBytes += ev.rawBytes;
      archiveRawBytes += ev.rawBytes;
    }
    let saved = 0;
    let isBlackboardHit = false;
    if (typeof ev.savedEstTokens === "number" && ev.savedEstTokens >= 0) {
      saved = ev.savedEstTokens;
      if (ev.name === "search_sessions" || ev.name === "read_session") {
        archiveDistillationTokens += saved;
      } else if ((ev.name === "SessionStart" || ev.name === "board_read") && saved > 0) {
        isBlackboardHit = true;
        blackboardHitCount += 1;
        blackboardHitTokens += saved;
      }
    } else if (ev.name === "SessionStart" && !ev.isError && (ev.entryCount ?? 0) > 0) {
      saved = BLACKBOARD_HIT_SAVED_TOKENS;
      isBlackboardHit = true;
      blackboardHitCount += 1;
      blackboardHitTokens += saved;
    } else if (ev.name === "board_read" && !ev.isError && ev.bytes > 120) {
      saved = BLACKBOARD_HIT_SAVED_TOKENS;
      isBlackboardHit = true;
      blackboardHitCount += 1;
      blackboardHitTokens += saved;
    }
    const isHit = isArchiveHit || isBlackboardHit;
    if (isHit) totalHits += 1;
    totalSavedEstTokens += saved;
    const bucket = toolBuckets.get(ev.name) || { durations: [], totalEstTokens: 0, errors: 0 };
    bucket.durations.push(ev.durationMs);
    bucket.totalEstTokens += ev.estTokens;
    if (ev.isError) bucket.errors += 1;
    toolBuckets.set(ev.name, bucket);
    const parsedTs = Date.parse(ev.ts);
    if (!Number.isNaN(parsedTs) && parsedTs >= cutoff24h) {
      todayEstTokens += ev.estTokens;
      todaySavedEstTokens += saved;
      if (isHit) todayHits += 1;
    }
    const dateKey = ev.ts.slice(0, 10);
    const dayBucket = dayBuckets.get(dateKey);
    if (dayBucket) {
      dayBucket.calls += 1;
      dayBucket.estTokens += ev.estTokens;
      dayBucket.savedEstTokens += saved;
    } else if (dateKey === todayKey) {
      dayBuckets.set(dateKey, { calls: 1, estTokens: ev.estTokens, savedEstTokens: saved });
    }
  }
  const byTool = [...toolBuckets.entries()].map(([name, info]) => {
    const stats = computeLatencyStats(info.durations);
    return {
      name,
      count: stats.count,
      avgMs: stats.avgMs,
      p95Ms: stats.p95Ms,
      totalEstTokens: info.totalEstTokens,
      errors: info.errors
    };
  }).sort((a, b) => b.totalEstTokens - a.totalEstTokens || b.count - a.count);
  const byDay = dayKeys.map((date) => {
    const b = dayBuckets.get(date) || { calls: 0, estTokens: 0, savedEstTokens: 0 };
    return { date, calls: b.calls, estTokens: b.estTokens, savedEstTokens: b.savedEstTokens };
  });
  return {
    totalEvents: events.length,
    hookCount: hookDurations.length,
    toolCount: toolDurations.length,
    errorCount,
    incompleteCount,
    totalEstTokens: hookEstTokens + toolEstTokens,
    hookEstTokens,
    toolEstTokens,
    todayEstTokens,
    totalSavedEstTokens,
    todaySavedEstTokens,
    totalHits,
    todayHits,
    totalRawBytes,
    savingsBreakdown: {
      archiveHitCount,
      archiveSentTokens,
      archiveDistillationTokens,
      archiveRawBytes,
      blackboardHitCount,
      blackboardHitTokens
    },
    hookLatency: computeLatencyStats(hookDurations),
    toolLatency: computeLatencyStats(toolDurations),
    byTool,
    byDay
  };
}

// src/dashboard.ts
var DASHBOARD_RESOURCE_URI = "ui://agy-recall/dashboard.html";
var DASHBOARD_MIME_TYPE = "text/html;profile=mcp-app";
var RG_CANDIDATES = process.platform === "win32" ? ["rg", "rg.exe"] : ["rg", "/usr/bin/rg", "/usr/local/bin/rg", "/opt/homebrew/bin/rg"];
var cachedRgAvailable = null;
function probeRgAvailable() {
  if (cachedRgAvailable !== null) return cachedRgAvailable;
  for (const bin of RG_CANDIDATES) {
    try {
      execFileSync3(bin, ["--version"], {
        timeout: 1500,
        stdio: ["ignore", "ignore", "ignore"]
      });
      cachedRgAvailable = true;
      return true;
    } catch {
    }
  }
  cachedRgAvailable = false;
  return false;
}
var TRIVIAL_PARENT_NAMES = /* @__PURE__ */ new Set([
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
  "github"
]);
function getScopeLabelsPath(boardsHome = "") {
  return path9.join(resolveBoardsHome(boardsHome), "scope-labels.json");
}
function loadScopeLabels(boardsHome = "") {
  const filePath = getScopeLabelsPath(boardsHome);
  try {
    if (!fs9.existsSync(filePath)) return {};
    const parsed = JSON.parse(fs9.readFileSync(filePath, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === "string" && v.trim()) {
        out[k] = v.trim().slice(0, 80);
      }
    }
    return out;
  } catch {
    return {};
  }
}
function saveScopeLabel(scopeKey, label, boardsHome = "") {
  const filePath = getScopeLabelsPath(boardsHome);
  const dir = path9.dirname(filePath);
  const labels = loadScopeLabels(boardsHome);
  const cleaned = String(label || "").trim().slice(0, 80);
  if (cleaned) {
    labels[scopeKey] = cleaned;
  } else {
    delete labels[scopeKey];
  }
  fs9.mkdirSync(dir, { recursive: true, mode: 448 });
  const tmpPath = path9.join(dir, `.scope-labels.tmp.${process.pid}.${crypto5.randomBytes(6).toString("hex")}`);
  let fd = null;
  try {
    fd = fs9.openSync(tmpPath, "wx", 384);
    fs9.writeFileSync(fd, `${JSON.stringify(labels, null, 2)}
`, "utf8");
    fs9.fsyncSync(fd);
    fs9.closeSync(fd);
    fd = null;
    fs9.renameSync(tmpPath, filePath);
  } catch (err) {
    if (fd !== null) {
      try {
        fs9.closeSync(fd);
      } catch {
      }
    }
    try {
      if (fs9.existsSync(tmpPath)) fs9.unlinkSync(tmpPath);
    } catch {
    }
    throw err;
  }
  return labels;
}
function computeCommonWorkspaceParentLabel(workspaces) {
  const normSet = /* @__PURE__ */ new Set();
  for (const w of workspaces) {
    const norm = normalizeCanonicalPath(w);
    if (norm) normSet.add(norm);
  }
  const unique = [...normSet];
  if (unique.length < 2) return "";
  const homeNorm = normalizeCanonicalPath(os2.homedir());
  const homeLow = homeNorm.toLowerCase();
  const parentCounts = /* @__PURE__ */ new Map();
  for (const ws of unique) {
    const parent = path9.posix.dirname(ws);
    if (!parent || parent === ws) continue;
    const nonEmptyCount = parent.split("/").filter(Boolean).length;
    if (nonEmptyCount < 2) continue;
    if (parent === homeNorm || parent.toLowerCase() === homeLow) continue;
    const baseLow = path9.posix.basename(parent).toLowerCase();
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
    return path9.posix.basename(bestParent);
  }
  return "";
}
function getModuleDir() {
  return path9.dirname(fileURLToPath(import.meta.url));
}
function loadDashboardHtml() {
  const overridePath = (process.env.AGY_RECALL_DASHBOARD_HTML || process.env.AGY_MEMORY_DASHBOARD_HTML || "").trim();
  if (overridePath && fs9.existsSync(overridePath)) {
    return fs9.readFileSync(overridePath, "utf8");
  }
  const bundledPath = path9.resolve(getModuleDir(), "dashboard.html");
  if (fs9.existsSync(bundledPath)) {
    return fs9.readFileSync(bundledPath, "utf8");
  }
  throw new Error(`Dashboard HTML not found at ${bundledPath}. Run \`npm run build\` first.`);
}
function computeSnapshotMode(entryCount, totalBytes) {
  if (entryCount === 0) return "empty";
  return totalBytes <= INLINE_BOARD_BYTE_CAP ? "inline" : "index";
}
function isModelVisible(tool) {
  const uiMeta = tool._meta?.ui;
  if (!uiMeta || typeof uiMeta !== "object" || Array.isArray(uiMeta)) return true;
  const vis = uiMeta.visibility;
  if (!Array.isArray(vis) || vis.length === 0) return true;
  return vis.includes("model");
}
function computeBaselineTokens(pluginRoot, toolDefs) {
  let rulesBytes = 0;
  try {
    const rulesPath = path9.join(pluginRoot, "rules", "AGENTS.md");
    if (fs9.existsSync(rulesPath)) {
      rulesBytes = fs9.statSync(rulesPath).size;
    }
  } catch {
    rulesBytes = 0;
  }
  let toolEagerConfig = {};
  try {
    const mcpCfgPath = path9.join(pluginRoot, "mcp_config.json");
    if (fs9.existsSync(mcpCfgPath)) {
      const cfg = JSON.parse(fs9.readFileSync(mcpCfgPath, "utf8"));
      if (cfg?.mcpServers?.memory?.tools && typeof cfg.mcpServers.memory.tools === "object") {
        toolEagerConfig = cfg.mcpServers.memory.tools;
      }
    }
  } catch {
    toolEagerConfig = {};
  }
  const eagerTools = [];
  const lazyTools = [];
  let eagerSchemaBytes = 0;
  let lazySchemaBytes = 0;
  for (const tool of toolDefs) {
    if (!isModelVisible(tool)) continue;
    const schemaBytes = Buffer.byteLength(
      JSON.stringify({
        name: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema
      }),
      "utf8"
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
    totalFixedEstTokens: rulesEstTokens + eagerSchemaEstTokens
  };
}
function buildScopeLabel(scope, workspaces, customLabels) {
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
    return path9.posix.basename(path9.posix.dirname(scope.commonGitDir)) || "repo";
  }
  if (scope.kind === "cli_workspace") {
    return path9.posix.basename(scope.root) || "workspace";
  }
  return "Unknown";
}
function collectDashboardState(opts = {}, toolDefs = []) {
  const boardsHome = resolveBoardsHome(opts.boardsHome || "");
  const customLabels = loadScopeLabels(boardsHome);
  const { entries: catalog, clientCounts, coverageLabel } = loadMultiClientCatalog(opts.dataDir || "");
  const pluginRoot = path9.resolve(getModuleDir(), "..");
  let currentScopeObj = null;
  let currentScope = "";
  if (opts.conversationId && opts.conversationId.trim()) {
    const ctx = resolveConversationContext({
      conversationId: opts.conversationId.trim(),
      overrideDataDir: opts.dataDir || "",
      catalog
    });
    if (ctx.scopeKey.kind !== "unresolved") {
      currentScopeObj = ctx.scopeKey;
      currentScope = formatScopeKey(ctx.scopeKey);
    }
  }
  const projectBuckets = /* @__PURE__ */ new Map();
  const unresolvedBucket = {
    sessionCount: 0,
    latestUpdatedMs: 0,
    sessions: []
  };
  const dirToScope = /* @__PURE__ */ new Map();
  const registerScope = (scope, label) => {
    if (scope.kind === "unresolved") return;
    const keyStr = formatScopeKey(scope);
    const dirName = path9.basename(scopeKeyToBoardDir(scope, boardsHome));
    dirToScope.set(dirName, { scope, scopeKey: keyStr, label });
  };
  registerScope({ kind: "global" }, "Global");
  for (const s of catalog) {
    const preview = {
      sessionId: s.sessionId,
      shortId: s.shortId,
      title: s.title || "(untitled)",
      updatedMs: s.updatedMs,
      client: s.client,
      stepCount: s.stepCount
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
        workspaces: /* @__PURE__ */ new Set(),
        sessionCount: 0,
        latestUpdatedMs: 0,
        sessions: []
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
  const projects = [];
  for (const [scopeKey, info] of projectBuckets.entries()) {
    const wsList = [...info.workspaces];
    const label = buildScopeLabel(info.scope, wsList, customLabels);
    registerScope(info.scope, label);
    const folderNames = [];
    for (const w of wsList) {
      const fn = formatWorkspaceLabel(w);
      if (fn && !folderNames.includes(fn)) folderNames.push(fn);
    }
    const recentSessions = [...info.sessions].sort((a, b) => b.updatedMs - a.updatedMs).slice(0, 8);
    projects.push({
      label,
      scopeKey,
      sessionCount: info.sessionCount,
      latestUpdatedMs: info.latestUpdatedMs,
      workspaces: folderNames,
      hasCustomLabel: Boolean(customLabels[scopeKey]),
      recentSessions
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
      recentSessions: [...unresolvedBucket.sessions].sort((a, b) => b.updatedMs - a.updatedMs).slice(0, 8)
    });
  }
  if (currentScopeObj) {
    const currentBucket = projectBuckets.get(currentScope);
    const currentWsList = currentBucket ? [...currentBucket.workspaces] : [];
    registerScope(currentScopeObj, buildScopeLabel(currentScopeObj, currentWsList, customLabels));
  }
  const boards = [];
  const seenDirs = /* @__PURE__ */ new Set();
  const boardsRoot = path9.join(boardsHome, "boards");
  const addBoardForScope = (scope, label) => {
    if (scope.kind === "unresolved") return;
    const boardDir = scopeKeyToBoardDir(scope, boardsHome);
    const dirName = path9.basename(boardDir);
    if (seenDirs.has(dirName)) return;
    seenDirs.add(dirName);
    const now = Date.now();
    const scopeKey = formatScopeKey(scope);
    const rawEntries = loadBoardEntries(scope, boardsHome);
    const mappedEntries = rawEntries.map((e) => {
      const bytes = Buffer.byteLength(e.body, "utf8");
      const isExpired = isBoardEntryExpired(e, now);
      return {
        key: e.key,
        title: e.title,
        body: e.body,
        revision: e.revision,
        updatedAt: e.updatedAt,
        ...e.expiresAt !== void 0 ? { expiresAt: e.expiresAt } : {},
        isExpired,
        bytes,
        estTokens: estimateTokens(bytes),
        ...e.source ? { source: e.source } : {},
        filePath: e.filePath,
        scopeKey,
        scopeLabel: label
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
      entries: mappedEntries
    });
  };
  addBoardForScope({ kind: "global" }, "Global");
  if (currentScopeObj && currentScopeObj.kind !== "global") {
    const known = dirToScope.get(path9.basename(scopeKeyToBoardDir(currentScopeObj, boardsHome)));
    addBoardForScope(currentScopeObj, known?.label || buildScopeLabel(currentScopeObj, [], customLabels));
  }
  try {
    if (fs9.existsSync(boardsRoot)) {
      const dirNames = fs9.readdirSync(boardsRoot).sort();
      for (const dirName of dirNames) {
        if (seenDirs.has(dirName) || dirName.startsWith(".")) continue;
        const fullDir = path9.join(boardsRoot, dirName);
        try {
          if (!fs9.statSync(fullDir).isDirectory()) continue;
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
  }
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
  const savedPlaybooks = [];
  const scopeLabelMap = /* @__PURE__ */ new Map();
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
    boardsHome
  });
  return {
    generatedAt: (/* @__PURE__ */ new Date()).toISOString(),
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
      dismissedCount
    },
    archive: {
      totalSessions: catalog.length,
      clientCounts,
      coverageLabel,
      projects: topProjects
    },
    backends: {
      nodeVersion: process.version,
      sqliteBackend: getNodeSqliteCtor() ? "node:sqlite" : "sqlite3 / fallback",
      rgAvailable: probeRgAvailable(),
      ftsIndex: getFtsIndexStats(boardsHome)
    },
    baselineTokens: computeBaselineTokens(pluginRoot, toolDefs),
    telemetry: {
      ...summary,
      recentEvents: [...events].reverse().slice(0, 80)
    }
  };
}

// src/tools.ts
import { performance } from "node:perf_hooks";

// src/search.ts
import { execFileSync as execFileSync4 } from "node:child_process";
import fs10 from "node:fs";
var RG_CANDIDATES2 = process.platform === "win32" ? ["rg", "rg.exe"] : ["rg", "/usr/bin/rg", "/usr/local/bin/rg", "/opt/homebrew/bin/rg"];
var VALID_SCOPES = /* @__PURE__ */ new Set(["all", "user", "assistant", "artifacts", "swarm"]);
var VALID_SEARCH_MODES = /* @__PURE__ */ new Set(["text", "bm25", "file_history", "error_history"]);
var IN_FLIGHT_WINDOW_MS = 180 * 1e3;
var JSON_ESCAPED_CHAR_RE = /["\\<>&\n\r\t]/;
var CJK_CHAR_RE = /[\u3400-\u9fff\uf900-\ufaff]/g;
function parseSearchQuery(rawQuery, isRegex) {
  const text = String(rawQuery || "").trim();
  if (!text) return { terms: [], regex: null, error: null };
  if (isRegex) {
    try {
      return { terms: [text], regex: new RegExp(text, "i"), error: null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        terms: [],
        regex: null,
        error: `Error: Invalid regular expression "${text}": ${msg}`
      };
    }
  }
  const terms = parseQueryTokens(text);
  return { terms, regex: null, error: null };
}
function buildCenteredSnippet2(text, terms, regex, radius = 95) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  let hitIdx = -1;
  if (regex) {
    const m = regex.exec(clean);
    if (m) hitIdx = m.index;
  } else {
    const low = clean.toLowerCase();
    for (const term of terms) {
      const idx = low.indexOf(term);
      if (idx >= 0 && (hitIdx === -1 || idx < hitIdx)) {
        hitIdx = idx;
      }
    }
  }
  if (hitIdx < 0) {
    return clean.length > radius * 2 ? `${safeSliceChars(clean, radius * 2 - 1)}\u2026` : clean;
  }
  const start = Math.max(0, hitIdx - radius);
  const end = Math.min(clean.length, hitIdx + radius + 35);
  const prefix = start > 0 ? "\u2026" : "";
  const suffix = end < clean.length ? "\u2026" : "";
  let slice = clean.slice(start, end);
  if (slice.length > 0) {
    const firstCode = slice.charCodeAt(0);
    if (firstCode >= 56320 && firstCode <= 57343) {
      slice = slice.slice(1);
    }
  }
  slice = safeSliceChars(slice, slice.length);
  return `${prefix}${slice}${suffix}`;
}
function rankSeedTerms(terms) {
  return [...terms].sort((a, b) => {
    const scoreOf = (term) => {
      const cjkMatches = term.match(CJK_CHAR_RE);
      const cjkCount = cjkMatches ? cjkMatches.length : 0;
      const nonCjkLen = term.length - cjkCount;
      return cjkCount * 3.5 + nonCjkLen;
    };
    return scoreOf(b) - scoreOf(a);
  });
}
function collectEligibleRgFiles(entries, scope) {
  const wantTranscript = scope === "all" || scope === "user" || scope === "assistant";
  const wantArtifacts = scope === "all" || scope === "artifacts";
  const wantSwarm = scope === "all" || scope === "swarm";
  const files = [];
  const fileToSession = /* @__PURE__ */ new Map();
  const registerFile = (filePath, canonicalId) => {
    files.push(filePath);
    fileToSession.set(normalizeFsPath(filePath), canonicalId);
  };
  for (const entry of entries) {
    if (wantTranscript && entry.hasTranscript) {
      let fullCoversCompact = false;
      if (entry.paths.transcriptFullPath) {
        try {
          const fullSize = fs10.statSync(entry.paths.transcriptFullPath).size;
          const compactSize = fs10.statSync(entry.paths.transcriptPath).size;
          fullCoversCompact = fullSize > 0 && fullSize >= compactSize;
        } catch {
          fullCoversCompact = false;
        }
      }
      if (fullCoversCompact) {
        registerFile(entry.paths.transcriptFullPath, entry.canonicalId);
      } else {
        registerFile(entry.paths.transcriptPath, entry.canonicalId);
        if (entry.paths.transcriptFullPath && fs10.existsSync(entry.paths.transcriptFullPath)) {
          registerFile(entry.paths.transcriptFullPath, entry.canonicalId);
        }
      }
    }
    if (wantArtifacts) {
      const arts = listSessionArtifactFiles(entry.paths.brainDir, { includeMeta: false });
      for (const art of arts) {
        registerFile(art.path, entry.canonicalId);
      }
    }
    if (wantSwarm && entry.hasSwarm && entry.paths.swarmBoardPath && fs10.existsSync(entry.paths.swarmBoardPath)) {
      registerFile(entry.paths.swarmBoardPath, entry.canonicalId);
    }
  }
  return { files, fileToSession };
}
function findMatchingSessionsWithRg(entries, pattern, isRegex, scope) {
  const { files, fileToSession } = collectEligibleRgFiles(entries, scope);
  if (files.length === 0) return /* @__PURE__ */ new Set();
  const CHUNK_SIZE = process.platform === "win32" ? 120 : 400;
  const matchedSessions = /* @__PURE__ */ new Set();
  for (let offset = 0; offset < files.length; offset += CHUNK_SIZE) {
    const slice = files.slice(offset, offset + CHUNK_SIZE);
    const args = ["--files-with-matches", "--ignore-case", "--no-messages", "--follow"];
    if (!isRegex) args.push("--fixed-strings");
    args.push("--", pattern, ...slice);
    let chunkDone = false;
    for (const rgBin of RG_CANDIDATES2) {
      try {
        const stdout = execFileSync4(rgBin, args, {
          encoding: "utf8",
          timeout: 4e3,
          maxBuffer: 4 * 1024 * 1024,
          stdio: ["ignore", "pipe", "ignore"]
        });
        for (const line of stdout.split(/\r?\n/)) {
          const hitFile = line.trim();
          if (!hitFile) continue;
          const sid = fileToSession.get(normalizeFsPath(hitFile));
          if (sid) matchedSessions.add(sid);
        }
        chunkDone = true;
        break;
      } catch (err) {
        const status = err?.status;
        if (typeof status === "number" && status === 1) {
          chunkDone = true;
          break;
        }
      }
    }
    if (!chunkDone) return null;
  }
  return matchedSessions;
}
function matchLowerOrRegex(lowText, origText, terms, regex) {
  if (!origText) return { matchedAny: false, matchedAll: false, hitTerms: /* @__PURE__ */ new Set() };
  if (regex) {
    const ok = regex.test(origText);
    return { matchedAny: ok, matchedAll: ok, hitTerms: ok ? /* @__PURE__ */ new Set(["__re__"]) : /* @__PURE__ */ new Set() };
  }
  const hitTerms = /* @__PURE__ */ new Set();
  for (const term of terms) {
    if (lowText.includes(term)) hitTerms.add(term);
  }
  return {
    matchedAny: hitTerms.size > 0,
    matchedAll: hitTerms.size === terms.length,
    hitTerms
  };
}
function selectDiverseSnippets(candidates, terms, maxSnippets) {
  if (candidates.length <= maxSnippets) {
    return [...candidates].sort((a, b) => b.score - a.score || b.stepIndex - a.stepIndex);
  }
  const remaining = [...candidates];
  const selected = [];
  const coveredTerms = /* @__PURE__ */ new Set();
  while (selected.length < maxSnippets && remaining.length > 0) {
    let bestIdx = 0;
    let bestEffective = -Infinity;
    for (let i = 0; i < remaining.length; i += 1) {
      const cand = remaining[i];
      let effective = cand.score;
      if (selected.length > 0 && terms.length > 1) {
        let newTerms = 0;
        for (const t of cand.hitTerms) {
          if (!coveredTerms.has(t)) newTerms += 1;
        }
        effective += newTerms * 4.5;
      }
      if (selected.length > 0) {
        const nearExisting = selected.some(
          (picked) => picked.role === cand.role && picked.stepIndex >= 0 && cand.stepIndex >= 0 && Math.abs(picked.stepIndex - cand.stepIndex) <= 12
        );
        if (nearExisting) effective -= 2;
        const distinctSource = selected.every((picked) => picked.sourceKind !== cand.sourceKind);
        if (distinctSource) effective += 1.2;
      }
      if (effective > bestEffective || effective === bestEffective && cand.stepIndex > remaining[bestIdx].stepIndex) {
        bestEffective = effective;
        bestIdx = i;
      }
    }
    const chosen = remaining.splice(bestIdx, 1)[0];
    selected.push(chosen);
    for (const t of chosen.hitTerms) coveredTerms.add(t);
  }
  return selected;
}
function scanSessionDoc(entry, {
  scope,
  terms,
  regex,
  maxSnippets,
  now,
  skipInFlightSelfPrompt,
  budget
}) {
  const sessionTermsFound = /* @__PURE__ */ new Set();
  const candidates = [];
  let titleMatched = false;
  let titleHitCount = 0;
  let skippedInFlight = false;
  if (scope === "all") {
    const titleText = `${entry.title} ${entry.preview}`.trim();
    const titleCheck = matchLowerOrRegex(titleText.toLowerCase(), titleText, terms, regex);
    if (titleCheck.matchedAny) {
      titleMatched = true;
      titleHitCount = titleCheck.hitTerms.size;
      for (const t of titleCheck.hitTerms) sessionTermsFound.add(t);
    }
  }
  const doc = getSearchableSessionDoc(entry, { includeFullTranscript: true, budget });
  const isRecentlyActive = doc.latestTranscriptMtimeMs > 0 && now - doc.latestTranscriptMtimeMs < IN_FLIGHT_WINDOW_MS;
  const wantTranscript = scope === "all" || scope === "user" || scope === "assistant";
  const wantArtifacts = scope === "all" || scope === "artifacts";
  const wantSwarm = scope === "all" || scope === "swarm";
  if (wantTranscript && doc.messages.length > 0) {
    for (let i = doc.messages.length - 1; i >= 0; i -= 1) {
      const msg = doc.messages[i];
      if (scope === "user" && msg.role !== "user") continue;
      if (scope === "assistant" && msg.role !== "assistant") continue;
      if (skipInFlightSelfPrompt && isRecentlyActive && msg.role === "user" && msg.stepIndex === doc.inFlightUserStepIndex) {
        skippedInFlight = true;
        continue;
      }
      const check = matchLowerOrRegex(msg.lowText, msg.text, terms, regex);
      if (!check.matchedAny) continue;
      for (const t of check.hitTerms) sessionTermsFound.add(t);
      const baseScore = (check.matchedAll ? 6 : 1.5 * check.hitTerms.size) + (msg.role === "user" ? 1 : 0.5);
      candidates.push({
        score: baseScore,
        stepIndex: msg.stepIndex,
        role: msg.role,
        sourceKind: msg.role,
        date: msg.date,
        hitTerms: check.hitTerms,
        excerpt: buildCenteredSnippet2(msg.text, terms, regex)
      });
    }
  }
  if (wantArtifacts && doc.artifacts.length > 0) {
    for (const art of doc.artifacts) {
      const check = matchLowerOrRegex(art.lowCombined, `${art.name}
${art.content}`, terms, regex);
      if (!check.matchedAny) continue;
      for (const t of check.hitTerms) sessionTermsFound.add(t);
      const baseScore = (check.matchedAll ? 7 : 2 * check.hitTerms.size) + 1.5;
      candidates.push({
        score: baseScore,
        stepIndex: -1,
        role: `artifact:${art.name}`,
        sourceKind: "artifact",
        artifactPath: art.path,
        artifactLines: art.lineCount,
        date: formatShortDate(art.updatedAt),
        hitTerms: check.hitTerms,
        excerpt: buildCenteredSnippet2(art.content, terms, regex)
      });
    }
  }
  if (wantSwarm && doc.board.length > 0) {
    for (let i = doc.board.length - 1; i >= 0; i -= 1) {
      const msg = doc.board[i];
      const check = matchLowerOrRegex(msg.lowText, `${msg.agent} ${msg.text}`, terms, regex);
      if (!check.matchedAny) continue;
      for (const t of check.hitTerms) sessionTermsFound.add(t);
      const baseScore = (check.matchedAll ? 6.5 : 1.5 * check.hitTerms.size) + 1;
      candidates.push({
        score: baseScore,
        stepIndex: msg.seq,
        role: `swarm:${msg.agent}`,
        sourceKind: "swarm",
        date: msg.date,
        hitTerms: check.hitTerms,
        excerpt: buildCenteredSnippet2(msg.text, terms, regex)
      });
    }
  }
  const requiredCount = regex ? 1 : terms.length;
  if (sessionTermsFound.size < requiredCount) {
    return { hit: null, skippedInFlight };
  }
  const topSnippets = selectDiverseSnippets(candidates, terms, maxSnippets);
  const titleScore = scope === "all" && titleMatched ? Math.round(10 * (titleHitCount / requiredCount)) : 0;
  const snippetScore = topSnippets.reduce((acc, s) => acc + s.score, 0);
  const hitBonus = Math.min(8, Math.log2(1 + candidates.length) * 2.5);
  const ageDays = entry.updatedMs > 0 ? Math.max(0, (now - entry.updatedMs) / (24 * 3600 * 1e3)) : 30;
  const recencyBonus = 8 / (1 + ageDays / 1.5);
  const tinyUntitledPenalty = !entry.title && entry.stepCount > 0 && entry.stepCount <= 5 ? -6 : 0;
  const score = titleScore + snippetScore + hitBonus + recencyBonus + tinyUntitledPenalty;
  return {
    hit: {
      entry,
      score,
      totalHits: candidates.length,
      titleMatched,
      snippets: topSnippets
    },
    skippedInFlight
  };
}
function formatListedSessions(eligible, opts) {
  const shown = eligible.slice(0, opts.maxSessions);
  const scopeNote = opts.scopeFilter ? `scope=${formatScopeKey(opts.scopeFilter)}` : `clients=${opts.coverageLabel}`;
  const wsNote = opts.workspace ? `, workspace~"${opts.workspace}"` : "";
  if (shown.length === 0) {
    return {
      text: `No matching conversations found (${scopeNote}${wsNote}).`,
      isError: false
    };
  }
  const lines = [`Recent conversations (${shown.length} of ${eligible.length} shown; ${scopeNote}${wsNote}):`, ""];
  for (const s of shown) {
    const artifacts = listSessionArtifactFiles(s.paths.brainDir, { includeMeta: false });
    const wsName = s.workspaces[0] ? formatWorkspaceLabel(s.workspaces[0]) : "";
    const badges = [];
    if (s.notFullyIdle) badges.push("active");
    if (s.hasSwarm) badges.push("swarm");
    if (artifacts.length > 0) badges.push(`${artifacts.length} artifacts`);
    if (s.isChild) badges.push("child");
    const badgeStr = badges.length > 0 ? ` [${badges.join(", ")}]` : "";
    const title = s.title || "(untitled)";
    const meta = [
      formatShortDate(s.updatedMs),
      formatRelativeTime(s.updatedMs, opts.now),
      s.client,
      wsName,
      s.stepCount > 0 ? `${s.stepCount} steps` : ""
    ].filter(Boolean).join(" \xB7 ");
    lines.push(`- **${s.shortId}** (${s.sessionId}) \u2014 ${title}${badgeStr}`);
    lines.push(`  ${meta}`);
    if (s.preview && s.preview !== s.title) {
      lines.push(`  Preview: ${safeSliceChars(s.preview.replace(/\s+/g, " ").trim(), 140)}`);
    }
  }
  return { text: truncateUtf8(lines.join("\n"), opts.maxChars), isError: false };
}
function attachMatchedRawBytes(result, eligible) {
  if (result.isError || !result.text) return result;
  const byId = /* @__PURE__ */ new Map();
  for (const s of eligible) byId.set(s.sessionId, s);
  const matchedIds = /* @__PURE__ */ new Set();
  const re = /^ID:\s+(\S+)\s*$/gm;
  let m;
  while ((m = re.exec(result.text)) !== null) {
    if (m[1]) matchedIds.add(m[1]);
  }
  if (matchedIds.size === 0) return result;
  let totalRaw = 0;
  for (const id of matchedIds) {
    const entry = byId.get(id);
    if (entry) totalRaw += measureSessionRawBytes(entry, false);
  }
  return totalRaw > 0 ? { ...result, rawBytes: totalRaw } : result;
}
function searchSessionsResult(opts = {}) {
  const {
    dataDir = "",
    query = "",
    mode = "text",
    scope = "all",
    regex: isRegex = false,
    conversationId = "",
    scopeKey: explicitScopeStr = "",
    allScopes = false,
    workspace = "",
    sessionId = "",
    includeChildren = false,
    excludeSessionId = "",
    sinceDays = 0,
    maxSessions = 10,
    maxSnippetsPerSession = 3,
    maxChars = 8200,
    maxScanBytes,
    maxScanMs
  } = opts;
  const safeMode = String(mode || "text").trim().toLowerCase();
  if (!VALID_SEARCH_MODES.has(safeMode)) {
    return {
      text: `Error: Invalid mode "${mode}". Expected one of: text, bm25, file_history, error_history.`,
      isError: true
    };
  }
  const targetSessionRef = String(sessionId || "").trim();
  const safeMaxSessions = Math.max(1, Math.min(25, Number(maxSessions) || 10));
  const safeMaxSnippets = Math.max(1, Math.min(8, Number(maxSnippetsPerSession) || 3));
  const safeMaxChars = clampMaxChars(maxChars, 8200);
  const { entries: catalog, coverageLabel } = loadMultiClientCatalog(dataDir);
  const now = Date.now();
  const minMs = sinceDays > 0 ? now - sinceDays * 24 * 3600 * 1e3 : 0;
  let activeScopeFilter = null;
  let effectiveExclude = excludeSessionId;
  if (!allScopes) {
    if (explicitScopeStr.trim()) {
      const parsed2 = parseExplicitScopeKey(explicitScopeStr);
      if (!parsed2 || parsed2.kind === "global") {
        return { text: `Error: Invalid scopeKey "${explicitScopeStr}".`, isError: true };
      }
      activeScopeFilter = parsed2;
    } else if (conversationId.trim()) {
      const ctx = resolveConversationContext({
        conversationId: conversationId.trim(),
        overrideDataDir: dataDir,
        catalog
      });
      if (ctx.scopeKey.kind === "unresolved") {
        return {
          text: `Error: Could not resolve project scope for conversation "${conversationId}"${ctx.diagnostic ? ` (${ctx.diagnostic})` : ""}. Pass allScopes=true or workspace to search without project scoping.`,
          isError: true
        };
      }
      activeScopeFilter = ctx.scopeKey;
      if (!targetSessionRef) {
        effectiveExclude = effectiveExclude ? `${effectiveExclude},${conversationId.trim()}` : conversationId.trim();
      }
    } else if (!targetSessionRef && !workspace.trim()) {
      return {
        text: "Error: Pass conversationId (from [agy-recall] startup header) to stay scoped to your project, or set allScopes=true to search across all projects.",
        isError: true
      };
    }
  }
  let eligible;
  if (targetSessionRef) {
    const resolved = resolveSessionEntry(dataDir, targetSessionRef, catalog);
    if (!resolved.entry) {
      return { text: `Error: ${resolved.error || `No conversation matched "${targetSessionRef}".`}`, isError: true };
    }
    const s = resolved.entry;
    const scopeMismatch = activeScopeFilter !== null && !scopeKeysEqual(s.scopeKey, activeScopeFilter);
    const excluded = scopeMismatch || effectiveExclude && matchesSessionId(s.sessionId, effectiveExclude, s.client) || minMs > 0 && s.updatedMs < minMs || !workspaceMatches(s.workspaces, workspace);
    eligible = excluded ? [] : [s];
  } else {
    eligible = catalog.filter((s) => {
      if (!includeChildren && s.isChild) return false;
      if (activeScopeFilter && !scopeKeysEqual(s.scopeKey, activeScopeFilter)) return false;
      if (effectiveExclude && matchesSessionId(s.sessionId, effectiveExclude, s.client)) return false;
      if (minMs > 0 && s.updatedMs < minMs) return false;
      if (!workspaceMatches(s.workspaces, workspace)) return false;
      return true;
    });
  }
  if (safeMode === "file_history") {
    return attachMatchedRawBytes(
      runFileHistorySearch({
        eligible,
        query,
        coverageLabel,
        maxSessions: safeMaxSessions,
        maxChars: safeMaxChars,
        maxScanBytes,
        maxScanMs
      }),
      eligible
    );
  }
  if (safeMode === "error_history") {
    return attachMatchedRawBytes(
      runErrorHistorySearch({
        eligible,
        query,
        coverageLabel,
        maxSessions: safeMaxSessions,
        maxChars: safeMaxChars,
        maxScanBytes,
        maxScanMs
      }),
      eligible
    );
  }
  if (safeMode === "bm25" && String(query || "").trim()) {
    const safeBm25Scope = String(scope || "all").trim().toLowerCase();
    if (!VALID_SCOPES.has(safeBm25Scope)) {
      return {
        text: `Error: Invalid scope "${scope}". Expected one of: all, user, assistant, artifacts, swarm.`,
        isError: true
      };
    }
    const scopeDesc2 = activeScopeFilter ? `projectScope=${formatScopeKey(activeScopeFilter)}` : `clients=${coverageLabel}`;
    const bm25Res = runBm25Search({
      eligible,
      query,
      scope: safeBm25Scope,
      coverageLabel,
      scopeDesc: scopeDesc2,
      maxSessions: safeMaxSessions,
      maxChars: safeMaxChars,
      maxScanBytes,
      maxScanMs
    });
    if (bm25Res) return attachMatchedRawBytes(bm25Res, eligible);
  }
  if (!String(query || "").trim()) {
    return formatListedSessions(eligible, {
      coverageLabel,
      scopeFilter: activeScopeFilter,
      workspace,
      maxSessions: safeMaxSessions,
      maxChars: safeMaxChars,
      now
    });
  }
  const safeScope = String(scope || "all").trim().toLowerCase();
  if (!VALID_SCOPES.has(safeScope)) {
    return {
      text: `Error: Invalid scope "${scope}". Expected one of: all, user, assistant, artifacts, swarm.`,
      isError: true
    };
  }
  const parsed = parseSearchQuery(query, Boolean(isRegex));
  if (parsed.error) {
    return { text: parsed.error, isError: true };
  }
  const { terms, regex } = parsed;
  if (terms.length === 0) {
    return formatListedSessions(eligible, {
      coverageLabel,
      scopeFilter: activeScopeFilter,
      workspace,
      maxSessions: safeMaxSessions,
      maxChars: safeMaxChars,
      now
    });
  }
  const budget = createScanBudget(maxScanBytes, maxScanMs);
  const hasJsonSpecial = terms.some((t) => JSON_ESCAPED_CHAR_RE.test(t));
  const uncachedEntries = eligible.filter((s) => !isSessionDocCached(s));
  let toScan = eligible;
  if (!targetSessionRef && uncachedEntries.length > 0 && !hasJsonSpecial) {
    let remainingUncached = uncachedEntries;
    const seedList = regex ? [terms[0]] : rankSeedTerms(terms).slice(0, 3);
    let rgFailed = false;
    const checkArtifactNames = safeScope === "all" || safeScope === "artifacts";
    for (const seedTerm of seedList) {
      if (remainingUncached.length === 0) break;
      const rgMatchedIds = findMatchingSessionsWithRg(remainingUncached, seedTerm, Boolean(regex), safeScope);
      if (!(rgMatchedIds instanceof Set)) {
        rgFailed = true;
        break;
      }
      remainingUncached = remainingUncached.filter((s) => {
        if (rgMatchedIds.has(s.canonicalId)) return true;
        if (safeScope === "all") {
          const titlePreview = `${s.title} ${s.preview}`.trim();
          if (regex ? regex.test(titlePreview) : titlePreview.toLowerCase().includes(seedTerm)) return true;
        }
        if (checkArtifactNames) {
          const arts = listSessionArtifactFiles(s.paths.brainDir, { includeMeta: false });
          if (arts.some((a) => regex ? regex.test(a.name) : a.name.toLowerCase().includes(seedTerm))) return true;
        }
        return false;
      });
      if (remainingUncached.length <= 3) break;
    }
    if (!rgFailed) {
      const keptUncached = new Set(remainingUncached.map((s) => s.canonicalId));
      toScan = eligible.filter((s) => isSessionDocCached(s) || keptUncached.has(s.canonicalId));
    }
  }
  const skipInFlightSelfPrompt = !targetSessionRef;
  const results = [];
  let skippedInFlightCount = 0;
  for (const entry of toScan) {
    if (!checkScanBudget(budget)) break;
    budget.sessionsScanned += 1;
    const { hit, skippedInFlight } = scanSessionDoc(entry, {
      scope: safeScope,
      terms,
      regex,
      maxSnippets: safeMaxSnippets,
      now,
      skipInFlightSelfPrompt,
      budget
    });
    if (skippedInFlight) skippedInFlightCount += 1;
    if (hit) results.push(hit);
  }
  results.sort((a, b) => b.score - a.score || b.entry.updatedMs - a.entry.updatedMs);
  const top = results.slice(0, safeMaxSessions);
  const incompleteNote = budget.incomplete ? `INCOMPLETE SCAN (${budget.sessionsScanned}/${toScan.length} candidates, ${(budget.bytesRead / (1024 * 1024)).toFixed(1)} MB; ${budget.reason}; narrow with workspace/sinceDays \u2014 do NOT treat 0-match as authoritative).` : "";
  const scopeDesc = activeScopeFilter ? `projectScope=${formatScopeKey(activeScopeFilter)}` : `clients=${coverageLabel}`;
  if (top.length === 0) {
    const scopeLabel = safeScope === "all" ? "transcripts, artifacts, and swarm boards" : safeScope;
    const filters = [];
    if (activeScopeFilter) filters.push(`projectScope=${formatScopeKey(activeScopeFilter)}`);
    if (workspace) filters.push(`workspace~"${workspace}"`);
    if (targetSessionRef) filters.push(`sessionId="${targetSessionRef}"`);
    if (skippedInFlightCount > 0) filters.push("excluded active in-flight prompt");
    const filterSuffix = filters.length > 0 ? `; ${filters.join(", ")}` : "";
    const statusLine = incompleteNote ? `
${incompleteNote}` : `
Complete scan (${eligible.length} eligible session(s), ${coverageLabel}).
Note: text mode searches user/assistant replies, artifacts, and Swarm only; for stemmed/ranked recall, try mode="bm25". For failed commands/exit codes or tool file edits, try mode="error_history" or mode="file_history".`;
    return {
      text: `No past conversations matched "${query}" (searched ${eligible.length} session(s) [${scopeDesc}] across ${scopeLabel}${filterSuffix}).${statusLine}`,
      isError: false
    };
  }
  const lines = [
    `Search "${query}" \u2014 ${results.length} matching conversation(s) (showing top ${top.length}, scope=${safeScope}, ${scopeDesc}${targetSessionRef ? `, session=${targetSessionRef}` : ""}):`
  ];
  if (incompleteNote) lines.push(incompleteNote);
  for (const r of top) {
    const e = r.entry;
    const wsName = e.workspaces[0] ? formatWorkspaceLabel(e.workspaces[0]) : "";
    lines.push(
      `
### ${e.shortId} \u2014 ${e.title || "(untitled)"} (${formatShortDate(e.updatedMs)}, ${formatRelativeTime(e.updatedMs, now)}${wsName ? `, ${wsName}` : ""})`
    );
    lines.push(`ID: ${e.sessionId}`);
    if (r.snippets.length === 0 && r.titleMatched) {
      lines.push(`- [title] ${e.title || e.preview}`);
    } else {
      for (const sn of r.snippets) {
        const stepTag = sn.stepIndex >= 0 ? ` #${sn.stepIndex}` : "";
        const dateTag = sn.date ? ` ${sn.date}` : "";
        const artMeta = sn.artifactPath ? ` (${sn.artifactLines ?? 0} lines, Path: ${sn.artifactPath})` : "";
        lines.push(`- [${sn.role}${stepTag}${dateTag}]${artMeta} ${sn.excerpt}`);
      }
    }
  }
  let totalRawBytes = 0;
  for (const r of top) {
    totalRawBytes += measureSessionRawBytes(r.entry, false);
  }
  return {
    text: truncateUtf8(lines.join("\n"), safeMaxChars),
    isError: false,
    ...totalRawBytes > 0 ? { rawBytes: totalRawBytes } : {}
  };
}

// src/tools.ts
var READ_ONLY_LOCAL = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false
};
var APP_ONLY_META = {
  ui: { visibility: ["app"] }
};
var DASHBOARD_PANE_META = {
  ui: { resourceUri: DASHBOARD_RESOURCE_URI },
  "com.google.antigravity/ui": {
    entrypoints: [
      { type: "aux_pane", title: "Memory Dashboard", hideFloatingComposer: true },
      { type: "global", title: "Memory Dashboard" }
    ]
  }
};
var TOOL_DEFINITIONS = [
  {
    name: "board_read",
    description: "Read active Project Blackboard entries (decisions, conventions, handoffs) with revisions, source sessions, and paths. Local read-only.",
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
        maxChars: { type: "integer", minimum: 200, maximum: 8200, description: "Char cap (default 8200)." }
      }
    }
  },
  {
    name: "board_post",
    description: "Create, replace, or delete one keyed Project Blackboard entry (entries/<key>.md). Updates and deletes require expectedRevision.",
    annotations: {
      title: "Update Project Blackboard",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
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
        delete: { type: "boolean", default: false, description: "Set true with expectedRevision to remove entry." }
      },
      required: ["key"]
    }
  },
  {
    name: "search_sessions",
    description: "List or search local Antigravity sessions (App/CLI/IDE). Omit query to list. Modes: 'text' (exact AND), 'bm25' (Porter-stemmed FTS5 + BM25 ranking), 'file_history' (writes vs reads), 'error_history' (failed commands/tests). Pass conversationId to scope to current project or allScopes=true for all projects.",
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
        maxChars: { type: "integer", minimum: 200, maximum: 8200, description: "Char cap (default 8200)." }
      }
    }
  },
  {
    name: "read_session",
    description: "Read one local Antigravity session by UUID or prefix (>=4 chars): 'digest', 'turns' (hydrated, charOffset paging), 'artifacts', or 'swarm' (newest-first).",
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
        maxChars: { type: "integer", minimum: 200, maximum: 8200, description: "Char cap (default 8200)." }
      },
      required: ["sessionId"]
    }
  },
  {
    name: "memory_dashboard",
    description: "Open the interactive agy-recall Dashboard (side pane / sidebar) to inspect shared project & global blackboards, session archive coverage, latency metrics, and estimated token cost.",
    annotations: { title: "Memory Dashboard", ...READ_ONLY_LOCAL },
    _meta: DASHBOARD_PANE_META,
    inputSchema: {
      type: "object",
      properties: {
        conversationId: {
          type: "string",
          description: "Optional current session UUID to highlight its project scope."
        }
      }
    }
  },
  {
    name: "dashboard_get_state",
    description: "App-only: fetch refreshed Memory Dashboard state.",
    annotations: { title: "Dashboard Refresh", ...READ_ONLY_LOCAL },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        conversationId: { type: "string" }
      }
    }
  },
  {
    name: "dashboard_save_entry",
    description: "App-only: create or update one Project Blackboard entry.",
    annotations: {
      title: "Dashboard Save Entry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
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
        expectedRevision: { type: "string" }
      },
      required: ["scopeKey", "key", "body"]
    }
  },
  {
    name: "dashboard_delete_entry",
    description: "App-only: delete one Project Blackboard entry.",
    annotations: {
      title: "Dashboard Delete Entry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        scopeKey: { type: "string" },
        key: { type: "string" },
        expectedRevision: { type: "string" }
      },
      required: ["scopeKey", "key", "expectedRevision"]
    }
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
        maxSessions: { type: "integer", minimum: 1, maximum: 25, default: 10 }
      },
      required: ["query"]
    }
  },
  {
    name: "dashboard_clear_telemetry",
    description: "App-only: clear telemetry.jsonl audit history.",
    annotations: {
      title: "Dashboard Clear Telemetry",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "dashboard_rename_scope",
    description: "App-only: set or clear a custom display label for a project scope.",
    annotations: {
      title: "Dashboard Rename Project",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        scopeKey: { type: "string" },
        label: { type: "string" }
      },
      required: ["scopeKey", "label"]
    }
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
        maxChars: { type: "integer", minimum: 200, maximum: 8200, default: 8200 }
      },
      required: ["sessionId"]
    }
  },
  {
    name: "dashboard_prune_expired",
    description: "App-only: permanently remove expired blackboard handoff entries across all boards.",
    annotations: {
      title: "Dashboard Prune Expired",
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
      openWorldHint: false
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {}
    }
  },
  {
    name: "dashboard_dismiss_playbook",
    description: "App-only: dismiss one or more mined playbook candidates so they do not reappear in Suggestions.",
    annotations: {
      title: "Dashboard Dismiss Playbook",
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    },
    _meta: APP_ONLY_META,
    inputSchema: {
      type: "object",
      properties: {
        candidateId: { type: "string", minLength: 1 },
        candidateIds: { type: "array", items: { type: "string", minLength: 1 } },
        dismissAll: { type: "boolean", default: false }
      }
    }
  }
];
function asString(v) {
  return typeof v === "string" ? v : v === void 0 || v === null ? "" : String(v);
}
function asOptionalNumber(v) {
  if (v === void 0 || v === null || v === "") return void 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : void 0;
}
function parseStrictBool(v, name) {
  if (v === void 0 || v === null) return { value: false };
  if (typeof v === "boolean") return { value: v };
  if (typeof v === "string") {
    const norm = v.trim().toLowerCase();
    if (norm === "" || norm === "false" || norm === "0") return { value: false };
    if (norm === "true" || norm === "1") return { value: true };
  }
  return { value: false, error: `Error: Invalid boolean value "${String(v)}" for ${name}. Expected true or false.` };
}
function resolveBoardToolScope(opts) {
  const scopeStr = opts.rawScope.trim() || opts.defaultScope;
  const cid = opts.conversationId.trim();
  if (scopeStr === "global") {
    const source = cid ? { client: "cli", conversationId: cid } : void 0;
    return { scope: { kind: "global" }, includeGlobal: false, source };
  }
  const explicit = parseExplicitScopeKey(scopeStr);
  if (explicit) {
    let source;
    if (cid) {
      const ctx2 = resolveConversationContext({ conversationId: cid, overrideDataDir: opts.dataDir });
      source = { client: ctx2.scopeKey.kind !== "unresolved" ? ctx2.client : "cli", conversationId: cid };
    }
    return { scope: explicit, includeGlobal: false, source };
  }
  if (scopeStr !== "project" && scopeStr !== "all") {
    return {
      scope: { kind: "unresolved" },
      includeGlobal: false,
      error: `Error: Invalid scope "${scopeStr}". Expected "project", "global", "all", or an explicit scope key.`
    };
  }
  if (!cid) {
    return {
      scope: { kind: "unresolved" },
      includeGlobal: false,
      error: 'Error: Pass conversationId (from [agy-recall] startup header) or scope="global" so board access stays isolated to the right project.'
    };
  }
  const ctx = resolveConversationContext({ conversationId: cid, overrideDataDir: opts.dataDir });
  if (ctx.scopeKey.kind === "unresolved") {
    return {
      scope: ctx.scopeKey,
      includeGlobal: false,
      error: `Error: Could not resolve project scope for conversation "${cid}"${ctx.diagnostic ? ` (${ctx.diagnostic})` : ""}.`
    };
  }
  return {
    scope: ctx.scopeKey,
    includeGlobal: scopeStr === "all",
    source: { client: ctx.client, conversationId: cid }
  };
}
function recordToolTelemetry(name, t0, result, scope, boardsHome, queryPreview) {
  const durationMs = Math.round((performance.now() - t0) * 10) / 10;
  const bytes = Buffer.byteLength(result.text, "utf8");
  const estTokens = estimateTokens(bytes);
  const rawBytes = result.rawBytes && result.rawBytes > 0 ? result.rawBytes : void 0;
  let savedEstTokens = 0;
  if (!result.isError && rawBytes !== void 0) {
    savedEstTokens = Math.max(0, estimateTokens(rawBytes) - estTokens);
  } else if (!result.isError && name === "board_read" && bytes > 120 && !result.text.includes("No active entries")) {
    savedEstTokens = BLACKBOARD_HIT_SAVED_TOKENS;
  }
  const incomplete = result.text.includes("INCOMPLETE SCAN");
  recordTelemetryEvent(
    {
      ts: (/* @__PURE__ */ new Date()).toISOString(),
      kind: "tool",
      name,
      scope,
      durationMs,
      bytes,
      estTokens,
      ...rawBytes !== void 0 ? { rawBytes } : {},
      savedEstTokens,
      isError: result.isError,
      ...incomplete ? { incomplete: true } : {},
      ...queryPreview ? { queryPreview: queryPreview.slice(0, 80) } : {}
    },
    boardsHome
  );
  return result;
}
function executeToolResult(name, rawArgs = {}, opts = {}) {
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
        defaultScope: "all"
      });
      if (resolved.error) {
        return recordToolTelemetry(name, t0, { text: resolved.error, isError: true }, "unresolved", boardsHome);
      }
      const keys = Array.isArray(args.keys) ? args.keys.map(asString).filter(Boolean) : typeof args.keys === "string" && args.keys.trim() ? args.keys.split(",").map((s) => s.trim()).filter(Boolean) : void 0;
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
        boardsHome
      });
      return recordToolTelemetry(name, t0, res, formatScopeKey(resolved.scope), boardsHome, query || void 0);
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
        defaultScope: "project"
      });
      if (resolved.error) {
        return recordToolTelemetry(name, t0, { text: resolved.error, isError: true }, "unresolved", boardsHome);
      }
      const step = asOptionalNumber(args.step);
      const key = asString(args.key);
      const source = resolved.source ? { ...resolved.source, ...step !== void 0 && step >= 0 ? { step: Math.floor(step) } : {} } : void 0;
      const res = boardPostResult({
        scope: resolved.scope,
        key,
        title: asString(args.title),
        body: asString(args.body),
        ttlDays: asOptionalNumber(args.ttlDays),
        delete: deleteFlag.value,
        expectedRevision: asString(args.expectedRevision),
        source,
        boardsHome
      });
      return recordToolTelemetry(
        name,
        t0,
        res,
        formatScopeKey(resolved.scope),
        boardsHome,
        key ? `${deleteFlag.value ? "delete" : "post"}:${key}` : void 0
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
      const scopeLabel = allScopesFlag.value ? "all-scopes" : asString(args.scopeKey) || (asString(args.conversationId) ? `conv:${asString(args.conversationId).slice(0, 8)}` : asString(args.workspace) || "scoped");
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
        maxChars: asOptionalNumber(args.maxChars)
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
        maxChars: asOptionalNumber(args.maxChars)
      });
      return recordToolTelemetry(
        name,
        t0,
        res,
        sessionId ? `session:${sessionId.slice(0, 8)}` : "unresolved",
        boardsHome,
        `mode:${mode}`
      );
    }
    case "memory_dashboard": {
      const state = collectDashboardState(
        {
          conversationId: asString(args.conversationId),
          dataDir,
          boardsHome
        },
        TOOL_DEFINITIONS
      );
      const summary = [
        `agy-recall Dashboard ready (${state.totalEntries} shared entry/entries across ${state.boards.length} board(s)).`,
        `Archive: ${state.archive.totalSessions} session(s) (${state.archive.coverageLabel}).`,
        `Baseline overhead: ~${state.baselineTokens.totalFixedEstTokens} tokens/turn (saving ~${state.baselineTokens.lazySavedEstTokens} tokens via lazy schemas).`,
        `Recorded activity: ${state.telemetry.totalEvents} event(s), ~${state.telemetry.totalEstTokens} est. tokens total.`
      ].join("\n");
      return {
        text: summary,
        isError: false,
        structuredContent: state
      };
    }
    case "dashboard_get_state": {
      const state = collectDashboardState(
        {
          conversationId: asString(args.conversationId),
          dataDir,
          boardsHome
        },
        TOOL_DEFINITIONS
      );
      return {
        text: `Dashboard state refreshed (${state.totalEntries} entries, ${state.telemetry.totalEvents} events).`,
        isError: false,
        structuredContent: state
      };
    }
    case "dashboard_save_entry": {
      const scopeKeyRaw = asString(args.scopeKey);
      const parsedScope = parseExplicitScopeKey(scopeKeyRaw);
      if (!parsedScope) {
        const msg = `Error: Invalid scopeKey "${scopeKeyRaw}".`;
        const state2 = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg,
          isError: true,
          structuredContent: { ok: false, message: msg, state: state2 }
        };
      }
      const res = boardPostResult({
        scope: parsedScope,
        key: asString(args.key),
        title: asString(args.title),
        body: asString(args.body),
        ttlDays: asOptionalNumber(args.ttlDays),
        expectedRevision: asString(args.expectedRevision),
        boardsHome
      });
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      return {
        text: res.text,
        isError: res.isError,
        structuredContent: { ok: !res.isError, message: res.text, state }
      };
    }
    case "dashboard_delete_entry": {
      const scopeKeyRaw = asString(args.scopeKey);
      const parsedScope = parseExplicitScopeKey(scopeKeyRaw);
      if (!parsedScope) {
        const msg = `Error: Invalid scopeKey "${scopeKeyRaw}".`;
        const state2 = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg,
          isError: true,
          structuredContent: { ok: false, message: msg, state: state2 }
        };
      }
      const res = boardPostResult({
        scope: parsedScope,
        key: asString(args.key),
        delete: true,
        expectedRevision: asString(args.expectedRevision),
        boardsHome
      });
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      return {
        text: res.text,
        isError: res.isError,
        structuredContent: { ok: !res.isError, message: res.text, state }
      };
    }
    case "dashboard_search": {
      const t0 = performance.now();
      const scopeKey = asString(args.scopeKey);
      const allScopes = args.allScopes === void 0 ? !scopeKey : parseStrictBool(args.allScopes, "allScopes").value;
      const res = searchSessionsResult({
        dataDir,
        query: asString(args.query),
        mode: asString(args.mode) || "text",
        scopeKey: allScopes ? "" : scopeKey,
        allScopes,
        maxSessions: asOptionalNumber(args.maxSessions) ?? 10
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
          estTokens
        }
      };
    }
    case "dashboard_clear_telemetry": {
      clearTelemetryEvents(boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      return {
        text: "Telemetry log cleared.",
        isError: false,
        structuredContent: { ok: true, message: "Telemetry log cleared.", state }
      };
    }
    case "dashboard_rename_scope": {
      const scopeKeyRaw = asString(args.scopeKey).trim();
      const parsedScope = parseExplicitScopeKey(scopeKeyRaw);
      if (!parsedScope || parsedScope.kind === "global") {
        const msg2 = `Error: Invalid project scopeKey "${scopeKeyRaw}".`;
        const state2 = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg2,
          isError: true,
          structuredContent: { ok: false, message: msg2, state: state2 }
        };
      }
      const label = asString(args.label).trim();
      saveScopeLabel(scopeKeyRaw, label, boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      const msg = label ? `Renamed "${scopeKeyRaw}" to "${label}".` : `Reset "${scopeKeyRaw}" to its auto-detected name.`;
      return {
        text: msg,
        isError: false,
        structuredContent: { ok: true, message: msg, state }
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
        maxChars: asOptionalNumber(args.maxChars) ?? 8200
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
          estTokens
        }
      };
    }
    case "dashboard_prune_expired": {
      const pruned = pruneExpiredBoardEntries(boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      const msg = pruned.prunedCount > 0 ? `Pruned ${pruned.prunedCount} expired entry/entries.` : "No expired entries to prune.";
      return {
        text: msg,
        isError: false,
        structuredContent: { ok: true, prunedCount: pruned.prunedCount, message: msg, state }
      };
    }
    case "dashboard_dismiss_playbook": {
      const dismissAllFlag = parseStrictBool(args.dismissAll, "dismissAll");
      if (dismissAllFlag.error) {
        const state2 = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: dismissAllFlag.error,
          isError: true,
          structuredContent: { ok: false, message: dismissAllFlag.error, state: state2 }
        };
      }
      if (dismissAllFlag.value) {
        const { entries: catalog } = loadMultiClientCatalog(dataDir);
        const currentState = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        const savedPlaybookKeys = new Set(currentState.playbooks.saved.map((e) => e.key));
        const allMined = minePlaybookCandidates({
          catalog,
          scopeLabels: /* @__PURE__ */ new Map(),
          savedPlaybookKeys,
          boardsHome,
          maxCandidates: Number.MAX_SAFE_INTEGER
        });
        const allIds = allMined.candidates.map((c) => c.id);
        if (allIds.length > 0) {
          dismissPlaybookCandidates(allIds, boardsHome);
        }
        const state2 = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        const msg2 = allIds.length > 0 ? `Dismissed all ${allIds.length} playbook candidate(s).` : "No pending playbook candidates to dismiss.";
        return {
          text: msg2,
          isError: false,
          structuredContent: { ok: true, message: msg2, state: state2 }
        };
      }
      const ids = [];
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
        const msg2 = "Error: candidateId, candidateIds, or dismissAll=true is required.";
        const state2 = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
        return {
          text: msg2,
          isError: true,
          structuredContent: { ok: false, message: msg2, state: state2 }
        };
      }
      dismissPlaybookCandidates(uniqueIds, boardsHome);
      const state = collectDashboardState({ dataDir, boardsHome }, TOOL_DEFINITIONS);
      const msg = `Dismissed ${uniqueIds.length} playbook candidate(s).`;
      return {
        text: msg,
        isError: false,
        structuredContent: { ok: true, message: msg, state }
      };
    }
    default:
      return { text: `Error: Unknown tool: ${name}`, isError: true };
  }
}

// src/mcp-server.ts
var SERVER_INFO = {
  name: "agy-recall",
  version: "0.2.0"
};
var SUPPORTED_PROTOCOL_VERSIONS = /* @__PURE__ */ new Set([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25"
]);
var DEFAULT_PROTOCOL_VERSION = "2025-06-18";
function handleJsonRpcMessage(msg) {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) {
    return {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32600,
        message: "Invalid Request"
      }
    };
  }
  const record = msg;
  const hasId = Object.prototype.hasOwnProperty.call(record, "id") && record.id !== void 0;
  const id = hasId ? record.id : null;
  const method = record.method;
  const params = record.params && typeof record.params === "object" && !Array.isArray(record.params) ? record.params : {};
  if (typeof method !== "string" || !method.trim()) {
    return {
      jsonrpc: "2.0",
      id: hasId ? id : null,
      error: {
        code: -32600,
        message: "Invalid Request: missing method"
      }
    };
  }
  if (!hasId || id === null) {
    return null;
  }
  try {
    if (method === "initialize") {
      const requested = String(params.protocolVersion ?? "");
      const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.has(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false }
          },
          serverInfo: SERVER_INFO,
          instructions: "Project Blackboard and Verbatim Session Archive for Google Antigravity. Read/update active project decisions and handoffs with board_read and board_post (pass conversationId from [agy-recall] startup header; pass expectedRevision to update or delete). List or search past sessions/edits/errors with search_sessions (omit query to list; use mode='error_history' for failures) and inspect one session with read_session."
        }
      };
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: { tools: TOOL_DEFINITIONS }
      };
    }
    if (method === "resources/list") {
      return {
        jsonrpc: "2.0",
        id,
        result: {
          resources: [
            {
              uri: DASHBOARD_RESOURCE_URI,
              name: "Memory Dashboard",
              description: "Interactive UI for agy-recall shared boards, archive coverage, latency, and token cost.",
              mimeType: DASHBOARD_MIME_TYPE,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      };
    }
    if (method === "resources/read") {
      const uri = String(params.uri ?? "");
      if (uri !== DASHBOARD_RESOURCE_URI) {
        return {
          jsonrpc: "2.0",
          id,
          error: {
            code: -32002,
            message: `Resource not found: ${uri}`
          }
        };
      }
      const html = loadDashboardHtml();
      return {
        jsonrpc: "2.0",
        id,
        result: {
          contents: [
            {
              uri: DASHBOARD_RESOURCE_URI,
              mimeType: DASHBOARD_MIME_TYPE,
              text: html,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      };
    }
    if (method === "resources/templates/list") {
      return { jsonrpc: "2.0", id, result: { resourceTemplates: [] } };
    }
    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id, result: { prompts: [] } };
    }
    if (method === "tools/call") {
      const toolName = String(params.name ?? "");
      const toolArgs = params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments) ? params.arguments : {};
      const { text, isError, structuredContent } = executeToolResult(toolName, toolArgs);
      const resultPayload = {
        content: [{ type: "text", text }]
      };
      if (structuredContent) {
        resultPayload.structuredContent = structuredContent;
      }
      if (isError) {
        resultPayload.isError = true;
      }
      return {
        jsonrpc: "2.0",
        id,
        result: resultPayload
      };
    }
    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32601,
        message: `Method not found: ${method}`
      }
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      jsonrpc: "2.0",
      id,
      result: {
        isError: true,
        content: [{ type: "text", text: `Error: ${errMsg}` }]
      }
    };
  }
}
function findHeaderSeparator(buf) {
  const crlfIdx = buf.indexOf("\r\n\r\n");
  if (crlfIdx !== -1) return { idx: crlfIdx, sepLen: 4 };
  const lfIdx = buf.indexOf("\n\n");
  if (lfIdx !== -1) return { idx: lfIdx, sepLen: 2 };
  return null;
}
function runMcpStdioServer() {
  let rawBuf = Buffer.alloc(0);
  let framingMode = null;
  const sendResponse = (resp) => {
    if (!resp) return;
    const payload = JSON.stringify(resp);
    if (framingMode === "lsp") {
      const byteLen = Buffer.byteLength(payload, "utf8");
      process.stdout.write(`Content-Length: ${byteLen}\r
\r
${payload}`);
    } else {
      process.stdout.write(`${payload}
`);
    }
  };
  const dispatchRawJson = (rawText) => {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      sendResponse({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" }
      });
      return;
    }
    if (Array.isArray(parsed)) {
      for (const item of parsed) sendResponse(handleJsonRpcMessage(item));
    } else {
      sendResponse(handleJsonRpcMessage(parsed));
    }
  };
  const processBuffer = () => {
    while (rawBuf.length > 0) {
      let lead = 0;
      while (lead < rawBuf.length && (rawBuf[lead] === 13 || rawBuf[lead] === 10)) {
        lead += 1;
      }
      if (lead > 0) rawBuf = rawBuf.subarray(lead);
      if (rawBuf.length === 0) return;
      const firstByte = rawBuf[0];
      const looksLikeJson = firstByte === 123 || firstByte === 91;
      if (!looksLikeJson) {
        const sep = findHeaderSeparator(rawBuf);
        if (!sep) return;
        const headerBlock = rawBuf.subarray(0, sep.idx).toString("ascii");
        const lenMatch = /content-length:\s*(\d+)/i.exec(headerBlock);
        if (lenMatch) {
          framingMode = "lsp";
          const bodyLen = Number.parseInt(lenMatch[1], 10);
          const bodyStart = sep.idx + sep.sepLen;
          if (rawBuf.length < bodyStart + bodyLen) return;
          const bodyStr = rawBuf.subarray(bodyStart, bodyStart + bodyLen).toString("utf8");
          rawBuf = rawBuf.subarray(bodyStart + bodyLen);
          dispatchRawJson(bodyStr);
          continue;
        }
      }
      const nlIdx = rawBuf.indexOf(10);
      if (nlIdx === -1) return;
      if (!framingMode) framingMode = "jsonl";
      const lineStr = rawBuf.subarray(0, nlIdx).toString("utf8");
      rawBuf = rawBuf.subarray(nlIdx + 1);
      dispatchRawJson(lineStr);
    }
  };
  process.stdin.on("data", (chunk) => {
    const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    rawBuf = Buffer.concat([rawBuf, bufChunk]);
    processBuffer();
  });
  process.stdin.on("end", () => {
    if (rawBuf.length > 0) {
      const rem = rawBuf.toString("utf8").trim();
      if (rem && (rem.startsWith("{") || rem.startsWith("["))) {
        if (!framingMode) framingMode = "jsonl";
        dispatchRawJson(rem);
      }
    }
  });
}
var BOOLEAN_CLI_FLAGS = /* @__PURE__ */ new Set([
  "all-scopes",
  "regex",
  "include-children",
  "tools",
  "thinking",
  "include-tools",
  "include-thinking",
  "delete",
  "dry-run"
]);
function parseCliArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i] ?? "";
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq >= 0) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const next = argv[i + 1];
        if (!BOOLEAN_CLI_FLAGS.has(key) && next !== void 0 && !next.startsWith("--")) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(tok);
    }
  }
  return { positional, flags };
}
function parseOptionalInt(val) {
  if (val === void 0 || val === "" || val === true || val === false) return void 0;
  const n = Number(val);
  return Number.isFinite(n) ? n : void 0;
}
function flagString(flags, key) {
  const v = flags[key];
  return typeof v === "string" ? v : "";
}
function parseBoolFlag(flags, key) {
  const v = flags[key];
  if (v === void 0 || v === false) return { value: false };
  if (v === true) return { value: true };
  const low = String(v).trim().toLowerCase();
  if (low === "true" || low === "1") return { value: true };
  if (low === "false" || low === "0") return { value: false };
  return { value: false, error: `Error: Invalid boolean value "${v}" for --${key}. Use true or false.` };
}
function runCliMode(argv) {
  const { positional, flags } = parseCliArgs(argv);
  const sub = (positional[0] || "help").toLowerCase();
  const execOpts = {
    ...flagString(flags, "data-dir") ? { dataDir: flagString(flags, "data-dir") } : {},
    ...flagString(flags, "boards-home") ? { boardsHome: flagString(flags, "boards-home") } : {}
  };
  const failBool = (res) => {
    if (!res.error) return false;
    process.stderr.write(`${res.error}
`);
    process.exitCode = 1;
    return true;
  };
  if (sub === "list" || sub === "search") {
    const regexFlag = parseBoolFlag(flags, "regex");
    const allScopesFlag = parseBoolFlag(flags, "all-scopes");
    const includeChildrenFlag = parseBoolFlag(flags, "include-children");
    if (failBool(regexFlag) || failBool(allScopesFlag) || failBool(includeChildrenFlag)) return;
    const query = positional.slice(1).join(" ") || flagString(flags, "query");
    const { text, isError } = executeToolResult(
      "search_sessions",
      {
        query: sub === "list" && !query ? "" : query,
        mode: flagString(flags, "mode") || "text",
        scope: flagString(flags, "scope") || "all",
        regex: regexFlag.value,
        conversationId: flagString(flags, "conversation"),
        scopeKey: flagString(flags, "scope-key"),
        allScopes: allScopesFlag.value,
        sessionId: flagString(flags, "session"),
        workspace: flagString(flags, "workspace"),
        includeChildren: includeChildrenFlag.value,
        excludeSessionId: flagString(flags, "exclude"),
        sinceDays: parseOptionalInt(flags["since-days"]),
        maxSessions: parseOptionalInt(flags.limit),
        maxChars: parseOptionalInt(flags["max-chars"])
      },
      execOpts
    );
    process.stdout.write(`${text}
`);
    if (isError) process.exitCode = 1;
    return;
  }
  if (sub === "read") {
    const toolsFlag = parseBoolFlag(flags, flags["include-tools"] !== void 0 ? "include-tools" : "tools");
    const thinkingFlag = parseBoolFlag(
      flags,
      flags["include-thinking"] !== void 0 ? "include-thinking" : "thinking"
    );
    if (failBool(toolsFlag) || failBool(thinkingFlag)) return;
    const sessionId = positional[1] || flagString(flags, "session");
    const { text, isError } = executeToolResult(
      "read_session",
      {
        sessionId,
        mode: flagString(flags, "mode") || "digest",
        startStep: parseOptionalInt(flags["start-step"]),
        endStep: parseOptionalInt(flags["end-step"]),
        tailTurns: parseOptionalInt(flags.tail),
        charOffset: parseOptionalInt(flags["char-offset"]),
        tailMessages: parseOptionalInt(flags.tail),
        startSeq: parseOptionalInt(flags["start-seq"]),
        endSeq: parseOptionalInt(flags["end-seq"]),
        query: flagString(flags, "query"),
        includeTools: toolsFlag.value,
        includeThinking: thinkingFlag.value,
        artifactName: flagString(flags, "artifact"),
        startLine: parseOptionalInt(flags["start-line"]),
        endLine: parseOptionalInt(flags["end-line"]),
        maxChars: parseOptionalInt(flags["max-chars"])
      },
      execOpts
    );
    process.stdout.write(`${text}
`);
    if (isError) process.exitCode = 1;
    return;
  }
  if (sub === "board-read") {
    const { text, isError } = executeToolResult(
      "board_read",
      {
        conversationId: flagString(flags, "conversation"),
        scope: flagString(flags, "scope") || "all",
        keys: flagString(flags, "keys"),
        query: positional.slice(1).join(" ") || flagString(flags, "query"),
        offset: parseOptionalInt(flags.offset),
        maxChars: parseOptionalInt(flags["max-chars"])
      },
      execOpts
    );
    process.stdout.write(`${text}
`);
    if (isError) process.exitCode = 1;
    return;
  }
  if (sub === "board-post") {
    const deleteFlag = parseBoolFlag(flags, "delete");
    if (failBool(deleteFlag)) return;
    const { text, isError } = executeToolResult(
      "board_post",
      {
        key: flagString(flags, "key") || positional[1] || "",
        title: flagString(flags, "title"),
        body: flagString(flags, "body") || positional.slice(2).join(" ") || "",
        conversationId: flagString(flags, "conversation"),
        step: parseOptionalInt(flags.step),
        scope: flagString(flags, "scope") || "project",
        expectedRevision: flagString(flags, "rev"),
        delete: deleteFlag.value
      },
      execOpts
    );
    process.stdout.write(`${text}
`);
    if (isError) process.exitCode = 1;
    return;
  }
  if (sub === "migrate-notes") {
    const dryRunFlag = parseBoolFlag(flags, "dry-run");
    if (failBool(dryRunFlag)) return;
    const rawTarget = flagString(flags, "scope") || "global";
    const parsedTarget = parseExplicitScopeKey(rawTarget);
    if (!parsedTarget) {
      process.stderr.write(`Error: Invalid target --scope "${rawTarget}". Use "global", "project/<id>", "cli_repo/<gitDir>", or "cli_workspace/<dir>".
`);
      process.exitCode = 1;
      return;
    }
    const sourceDataDir = flagString(flags, "data-dir") || resolveDataDir();
    const res = migrateLegacyNotes({
      sourceDataDir,
      targetScope: parsedTarget,
      boardsHome: execOpts.boardsHome,
      dryRun: dryRunFlag.value
    });
    const prefix = dryRunFlag.value ? "[dry-run] " : "";
    process.stdout.write(
      `${prefix}Migrated legacy notes from ${sourceDataDir}: imported=${res.imported}, skipped=${res.skipped}
${res.details.join("\n")}
`
    );
    return;
  }
  process.stdout.write(
    [
      `agy-recall v${SERVER_INFO.version} CLI usage:`,
      "  node dist/mcp-server.mjs --cli board-read [--conversation <id> | --scope global|project/<id>] [--keys a,b] [query]",
      "  node dist/mcp-server.mjs --cli board-post --key <slug> --body <md> [--title <t>] [--conversation <id> | --scope global|project/<id>] [--rev <hash>] [--delete]",
      "  node dist/mcp-server.mjs --cli search [--mode text|file_history|error_history] [--conversation <id>] [--all-scopes] [--workspace <dir>] [--limit 10] [query]",
      "  node dist/mcp-server.mjs --cli read <sessionId> [--mode digest|turns|artifacts|swarm] [--tail 20] [--start-seq N] [--end-seq N] [--char-offset N]",
      "  node dist/mcp-server.mjs --cli migrate-notes --scope global|project/<id> [--data-dir <dir>] [--dry-run]"
    ].join("\n") + "\n"
  );
}
var cliFlagIdx = process.argv.indexOf("--cli");
if (cliFlagIdx >= 0) {
  runCliMode(process.argv.slice(cliFlagIdx + 1));
} else {
  runMcpStdioServer();
}
