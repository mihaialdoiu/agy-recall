import fs from "node:fs";
import path from "node:path";
import { formatScopeKey, getNodeSqliteCtor, resolveBoardsHome } from "./scope.js";
import {
  formatRelativeTime,
  formatShortDate,
  formatWorkspaceLabel,
  getSearchableSessionDoc,
  listSessionArtifactFiles,
  safeSliceChars,
  truncateUtf8,
} from "./store.js";
import { checkScanBudget, createScanBudget } from "./stream.js";
import type { SessionEntry, ToolResult } from "./types.js";

const FTS_STOPWORDS = new Set([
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
  "which",
]);

interface FtsStmt {
  all?: (...args: unknown[]) => Array<Record<string, unknown>>;
  get?: (...args: unknown[]) => Record<string, unknown> | undefined;
  run?: (...args: unknown[]) => unknown;
}

interface FtsConn {
  exec?: (sql: string) => void;
  prepare: (sql: string) => FtsStmt;
  close: () => void;
}

export interface FtsIndexStats {
  available: boolean;
  indexedSessions: number;
  sizeBytes: number;
}

function getFtsDbPath(boardsHome = ""): string {
  return path.join(resolveBoardsHome(boardsHome), "search-index.db");
}

function openFtsDb(boardsHome = "", createIfMissing = true): FtsConn | null {
  if (process.env.AGY_RECALL_FTS === "0") return null;
  const DatabaseSync = getNodeSqliteCtor();
  if (!DatabaseSync) return null;
  const dbPath = getFtsDbPath(boardsHome);
  if (!createIfMissing && !fs.existsSync(dbPath)) return null;
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(dbPath, { timeout: 1000 }) as unknown as FtsConn;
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

function fileSig(filePath: string): string {
  if (!filePath) return "none";
  try {
    const st = fs.statSync(filePath);
    return `${st.size}:${Math.floor(st.mtimeMs)}`;
  } catch {
    return "missing";
  }
}

export function computeSessionIndexSig(entry: SessionEntry): string {
  const arts = listSessionArtifactFiles(entry.paths.brainDir, { includeMeta: false });
  const artMaxMtime = arts.reduce((m, a) => (a.updatedAt > m ? a.updatedAt : m), 0);
  const artTotalSize = arts.reduce((s, a) => s + a.size, 0);
  return [
    fileSig(entry.paths.transcriptPath),
    fileSig(entry.paths.transcriptFullPath),
    fileSig(entry.paths.swarmBoardPath),
    `${arts.length}:${Math.floor(artMaxMtime)}:${artTotalSize}`,
    Math.floor(entry.updatedMs),
    entry.title,
  ].join("|");
}

export function extractFtsTerms(query: string): string[] {
  const matches = String(query || "")
    .toLowerCase()
    .match(/[a-z0-9\u3400-\u9fff]+/g);
  if (!matches || matches.length === 0) return [];
  const unique: string[] = [];
  for (const tok of matches) {
    if (!unique.includes(tok)) unique.push(tok);
  }
  const filtered = unique.filter((tok) => !FTS_STOPWORDS.has(tok) && tok.length > 1);
  const chosen = filtered.length >= 1 ? filtered : unique;
  return chosen.slice(0, 16);
}

function buildCenteredSnippet(text: string, terms: string[], radius = 95): string {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const low = clean.toLowerCase();
  let hitIdx = -1;
  for (const term of terms) {
    const idx = low.indexOf(term);
    if (idx >= 0 && (hitIdx === -1 || idx < hitIdx)) {
      hitIdx = idx;
    } else if (hitIdx === -1 && term.length >= 4) {
      // Fallback prefix match for stemmed words (e.g. "deploy" matching "Deploying")
      const stem = term.slice(0, Math.max(4, term.length - 2));
      const stemIdx = low.indexOf(stem);
      if (stemIdx >= 0) hitIdx = stemIdx;
    }
  }
  if (hitIdx < 0) {
    return clean.length > radius * 2 ? `${safeSliceChars(clean, radius * 2 - 1)}…` : clean;
  }
  const start = Math.max(0, hitIdx - radius);
  const end = Math.min(clean.length, hitIdx + radius + 35);
  const prefix = start > 0 ? "…" : "";
  const suffix = end < clean.length ? "…" : "";
  let slice = clean.slice(start, end);
  if (slice.length > 0) {
    const firstCode = slice.charCodeAt(0);
    if (firstCode >= 0xdc00 && firstCode <= 0xdfff) {
      slice = slice.slice(1);
    }
  }
  return `${prefix}${safeSliceChars(slice, slice.length)}${suffix}`;
}

export function getFtsIndexStats(boardsHome = ""): FtsIndexStats {
  const dbPath = getFtsDbPath(boardsHome);
  const available = process.env.AGY_RECALL_FTS !== "0" && getNodeSqliteCtor() !== null;
  if (!available || !fs.existsSync(dbPath)) {
    return { available, indexedSessions: 0, sizeBytes: 0 };
  }
  let sizeBytes = 0;
  try {
    sizeBytes = fs.statSync(dbPath).size;
  } catch {
    sizeBytes = 0;
  }
  const db = openFtsDb(boardsHome, false);
  if (!db) return { available, indexedSessions: 0, sizeBytes };
  try {
    const stmt = db.prepare("SELECT COUNT(*) AS cnt FROM indexed_sessions");
    const row = typeof stmt.get === "function" ? stmt.get() : undefined;
    return {
      available: true,
      indexedSessions: Number(row?.cnt ?? 0),
      sizeBytes,
    };
  } catch {
    return { available, indexedSessions: 0, sizeBytes };
  } finally {
    try {
      db.close();
    } catch {
      // Ignore close error
    }
  }
}

export interface Bm25SearchOptions {
  eligible: SessionEntry[];
  query: string;
  scope: string;
  coverageLabel: string;
  scopeDesc: string;
  maxSessions: number;
  maxChars: number;
  maxScanBytes?: number;
  maxScanMs?: number;
  boardsHome?: string;
}

interface FtsRow {
  canonical_id: string;
  session_id: string;
  source_kind: string;
  role: string;
  step_index: number;
  doc_date: string;
  artifact_path: string;
  artifact_lines: number;
  title: string;
  body: string;
  bm25_score: number;
}

function queryFts(
  db: FtsConn,
  matchExpr: string,
  eligibleIds: string[],
  scope: string,
  limit = 160,
): FtsRow[] {
  const conditions = ["docs_fts MATCH ?"];
  const params: unknown[] = [matchExpr];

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
    bm25_score: Number(r.bm25_score ?? 0),
  }));
}

export function runBm25Search(opts: Bm25SearchOptions): ToolResult | null {
  const terms = extractFtsTerms(opts.query);
  if (terms.length === 0) {
    return {
      text: `No searchable terms in query "${opts.query}".`,
      isError: false,
    };
  }

  const db = openFtsDb(opts.boardsHome || "", true);
  if (!db) return null;

  try {
    const budget = createScanBudget(opts.maxScanBytes, opts.maxScanMs);
    const eligibleById = new Map<string, SessionEntry>();
    for (const s of opts.eligible) eligibleById.set(s.canonicalId, s);
    const eligibleIds = [...eligibleById.keys()];

    // Load existing index signatures once
    const existingSigs = new Map<string, string>();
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
            titleText,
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
            msg.text,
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
            art.content,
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
            `${bm.agent} ${bm.text}`,
          );
        }
        upsertMetaStmt.run?.(
          entry.canonicalId,
          entry.sessionId,
          entry.client,
          formatScopeKey(entry.scopeKey),
          sig,
          Math.floor(entry.updatedMs),
        );
        if (typeof db.exec === "function") db.exec("COMMIT");
      } catch (err) {
        if (typeof db.exec === "function") {
          try {
            db.exec("ROLLBACK");
          } catch {
            // Ignore rollback error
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

    const incompleteNote = budget.incomplete
      ? `INCOMPLETE INDEX (${budget.sessionsScanned} re-indexed, ${(budget.bytesRead / (1024 * 1024)).toFixed(1)} MB; ${budget.reason}; narrow with workspace/sinceDays).`
      : "";

    if (rows.length === 0) {
      const statusLine = incompleteNote
        ? `\n${incompleteNote}`
        : `\nComplete BM25 scan (${opts.eligible.length} eligible session(s), ${opts.coverageLabel}).`;
      return {
        text: `No past conversations matched "${opts.query}" in mode="bm25" (terms: ${terms.join(", ")}; ${opts.scopeDesc}).${statusLine}`,
        isError: false,
      };
    }

    // Group rows by session and rank by best BM25 + light recency boost
    const now = Date.now();
    const grouped = new Map<string, { entry: SessionEntry; bestBm25: number; hits: FtsRow[] }>();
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
      // Lower bm25_score is better in SQLite FTS5
      const aAge = a.entry.updatedMs > 0 ? Math.max(0, (now - a.entry.updatedMs) / 86_400_000) : 30;
      const bAge = b.entry.updatedMs > 0 ? Math.max(0, (now - b.entry.updatedMs) / 86_400_000) : 30;
      const aScore = a.bestBm25 - 0.5 / (1 + aAge / 7);
      const bScore = b.bestBm25 - 0.5 / (1 + bAge / 7);
      return aScore - bScore;
    });

    const top = ranked.slice(0, opts.maxSessions);
    const modeNote = relaxedOr ? "BM25 relaxed OR match" : "BM25 stemmed match";
    const lines = [
      `Search "${opts.query}" — ${ranked.length} matching conversation(s) (showing top ${top.length}, ${modeNote}, scope=${opts.scope}, ${opts.scopeDesc}):`,
    ];
    if (incompleteNote) lines.push(incompleteNote);

    for (const item of top) {
      const e = item.entry;
      const wsName = e.workspaces[0] ? formatWorkspaceLabel(e.workspaces[0]) : "";
      lines.push(
        `\n### ${e.shortId} — ${e.title || "(untitled)"} (${formatShortDate(e.updatedMs)}, ${formatRelativeTime(e.updatedMs, now)}${wsName ? `, ${wsName}` : ""}, bm25=${item.bestBm25.toFixed(2)})`,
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
      // Ignore close error
    }
  }
}
