import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveBoardsHome } from "./scope.js";

const MAX_TELEMETRY_FILE_BYTES = 2 * 1024 * 1024;
const KEEP_LINES_ON_ROTATE = 2000;
export const BLACKBOARD_HIT_SAVED_TOKENS = 2000;

export interface TelemetryEvent {
  ts: string;
  kind: "hook" | "tool";
  name: string;
  scope: string;
  durationMs: number;
  bytes: number;
  estTokens: number;
  rawBytes?: number;
  savedEstTokens?: number;
  isError: boolean;
  incomplete?: boolean;
  boardMode?: string;
  entryCount?: number;
  queryPreview?: string;
}

export interface LatencyStats {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

export interface ToolTelemetrySummary {
  name: string;
  count: number;
  avgMs: number;
  p95Ms: number;
  totalEstTokens: number;
  errors: number;
}

export interface SavingsBreakdown {
  archiveHitCount: number;
  archiveSentTokens: number;
  archiveDistillationTokens: number;
  archiveRawBytes: number;
  blackboardHitCount: number;
  blackboardHitTokens: number;
}

export interface DailyTelemetrySummary {
  date: string;
  calls: number;
  estTokens: number;
  savedEstTokens: number;
}

export interface TelemetrySummary {
  totalEvents: number;
  hookCount: number;
  toolCount: number;
  errorCount: number;
  incompleteCount: number;
  totalEstTokens: number;
  hookEstTokens: number;
  toolEstTokens: number;
  todayEstTokens: number;
  totalSavedEstTokens: number;
  todaySavedEstTokens: number;
  totalHits: number;
  todayHits: number;
  totalRawBytes: number;
  savingsBreakdown: SavingsBreakdown;
  hookLatency: LatencyStats;
  toolLatency: LatencyStats;
  byTool: ToolTelemetrySummary[];
  byDay: DailyTelemetrySummary[];
}

export function estimateTokens(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / 4);
}

export function getTelemetryFilePath(boardsHome = ""): string {
  return path.join(resolveBoardsHome(boardsHome), "telemetry.jsonl");
}

function rotateTelemetryIfNeeded(filePath: string): void {
  let st: fs.Stats;
  try {
    st = fs.statSync(filePath);
  } catch {
    return;
  }
  if (st.size <= MAX_TELEMETRY_FILE_BYTES) return;

  const raw = fs.readFileSync(filePath, "utf8");
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const kept = lines.slice(-KEEP_LINES_ON_ROTATE);
  const tmpPath = path.join(
    path.dirname(filePath),
    `.telemetry.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`,
  );
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeFileSync(fd, kept.length > 0 ? `${kept.join("\n")}\n` : "", "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, filePath);
  } catch {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close failure
      }
    }
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // Ignore cleanup failure
    }
  }
}

export function recordTelemetryEvent(event: TelemetryEvent, boardsHome = ""): void {
  if (process.env.AGY_RECALL_TELEMETRY === "0" || process.env.AGY_MEMORY_TELEMETRY === "0") return;
  try {
    const filePath = getTelemetryFilePath(boardsHome);
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    rotateTelemetryIfNeeded(filePath);
    const line = `${JSON.stringify(event)}\n`;
    const fd = fs.openSync(filePath, "a", 0o600);
    try {
      fs.writeFileSync(fd, line, "utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Telemetry must never break hook or tool execution.
  }
}

export function readTelemetryEvents(boardsHome = "", limit = 500): TelemetryEvent[] {
  const filePath = getTelemetryFilePath(boardsHome);
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return [];
  }
  const lines = raw.split(/\r?\n/);
  const events: TelemetryEvent[] = [];
  for (let i = lines.length - 1; i >= 0 && events.length < limit; i -= 1) {
    const line = lines[i]?.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line) as Partial<TelemetryEvent>;
      if (
        typeof parsed.ts !== "string" ||
        (parsed.kind !== "hook" && parsed.kind !== "tool") ||
        typeof parsed.name !== "string"
      ) {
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
        ...(typeof parsed.rawBytes === "number" && Number.isFinite(parsed.rawBytes) && parsed.rawBytes >= 0
          ? { rawBytes: parsed.rawBytes }
          : {}),
        ...(typeof parsed.savedEstTokens === "number" && Number.isFinite(parsed.savedEstTokens) && parsed.savedEstTokens >= 0
          ? { savedEstTokens: parsed.savedEstTokens }
          : {}),
        isError: Boolean(parsed.isError),
        ...(parsed.incomplete !== undefined ? { incomplete: Boolean(parsed.incomplete) } : {}),
        ...(typeof parsed.boardMode === "string" ? { boardMode: parsed.boardMode } : {}),
        ...(typeof parsed.entryCount === "number" ? { entryCount: parsed.entryCount } : {}),
        ...(typeof parsed.queryPreview === "string" ? { queryPreview: parsed.queryPreview } : {}),
      });
    } catch {
      // Skip corrupted lines
    }
  }
  events.reverse();
  return events;
}

export function clearTelemetryEvents(boardsHome = ""): void {
  const filePath = getTelemetryFilePath(boardsHome);
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // Ignore missing/unremovable file
  }
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx] ?? 0;
}

function computeLatencyStats(durations: number[]): LatencyStats {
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
    maxMs: round1(sorted[sorted.length - 1] ?? 0),
  };
}

export function summarizeTelemetry(events: TelemetryEvent[], now = Date.now()): TelemetrySummary {
  const hookDurations: number[] = [];
  const toolDurations: number[] = [];
  const toolBuckets = new Map<
    string,
    { durations: number[]; totalEstTokens: number; errors: number }
  >();
  const dayBuckets = new Map<string, { calls: number; estTokens: number; savedEstTokens: number }>();

  const dayKeys: string[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const d = new Date(now - i * 24 * 3600 * 1000);
    const key = d.toISOString().slice(0, 10);
    dayKeys.push(key);
    dayBuckets.set(key, { calls: 0, estTokens: 0, savedEstTokens: 0 });
  }
  const todayKey = dayKeys[dayKeys.length - 1] ?? "";
  const cutoff24h = now - 24 * 3600 * 1000;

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

    const isArchiveHit =
      !ev.isError &&
      (ev.name === "search_sessions" || ev.name === "read_session") &&
      typeof ev.rawBytes === "number" &&
      ev.rawBytes > 0;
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

  const byTool: ToolTelemetrySummary[] = [...toolBuckets.entries()]
    .map(([name, info]) => {
      const stats = computeLatencyStats(info.durations);
      return {
        name,
        count: stats.count,
        avgMs: stats.avgMs,
        p95Ms: stats.p95Ms,
        totalEstTokens: info.totalEstTokens,
        errors: info.errors,
      };
    })
    .sort((a, b) => b.totalEstTokens - a.totalEstTokens || b.count - a.count);

  const byDay: DailyTelemetrySummary[] = dayKeys.map((date) => {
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
      blackboardHitTokens,
    },
    hookLatency: computeLatencyStats(hookDurations),
    toolLatency: computeLatencyStats(toolDurations),
    byTool,
    byDay,
  };
}
