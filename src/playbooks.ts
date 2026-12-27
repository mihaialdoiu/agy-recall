import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { formatScopeKey, resolveBoardsHome } from "./scope.js";
import { createScanBudget } from "./stream.js";
import { extractSessionTraceDoc } from "./trace.js";
import type { SessionEntry } from "./types.js";

export interface PlaybookCandidate {
  id: string;
  suggestedKey: string;
  suggestedTitle: string;
  trigger: string;
  errorSnippet: string;
  invocation: string;
  editedFiles: string[];
  suggestedBody: string;
  scopeKey: string;
  scopeLabel: string;
  occurrences: number;
  sessionId: string;
  shortId: string;
  stepIndex: number;
  updatedMs: number;
}

function getDismissedPath(boardsHome = ""): string {
  return path.join(resolveBoardsHome(boardsHome), "dismissed-playbooks.json");
}

export function loadDismissedPlaybooks(boardsHome = ""): Set<string> {
  const filePath = getDismissedPath(boardsHome);
  try {
    if (!fs.existsSync(filePath)) return new Set();
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    const out = new Set<string>();
    for (const item of parsed) {
      if (typeof item === "string" && item.trim()) out.add(item.trim());
    }
    return out;
  } catch {
    return new Set();
  }
}

export function dismissPlaybookCandidates(candidateIds: string[], boardsHome = ""): Set<string> {
  const dismissed = loadDismissedPlaybooks(boardsHome);
  const valid = candidateIds.map((id) => String(id || "").trim()).filter(Boolean);
  if (valid.length === 0) return dismissed;
  for (const id of valid) dismissed.add(id);

  const filePath = getDismissedPath(boardsHome);
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(dir, `.dismissed-playbooks.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "wx", 0o600);
    fs.writeFileSync(fd, `${JSON.stringify([...dismissed].sort(), null, 2)}\n`, "utf8");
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
  return dismissed;
}

export function dismissPlaybookCandidate(candidateId: string, boardsHome = ""): Set<string> {
  return dismissPlaybookCandidates([candidateId], boardsHome);
}

function normalizeErrorSignature(snippet: string): string {
  return String(snippet || "")
    .toLowerCase()
    .replace(/\b[0-9a-f]{7,64}\b/g, "<hex>")
    .replace(/\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?z?/g, "<ts>")
    .replace(/:\d+(?::\d+)?\b/g, ":<n>")
    .replace(/\b\d+\b/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function buildSuggestedKey(invocation: string, id: string): string {
  const cleaned = String(invocation || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/g, "");
  const cmdSlug = cleaned || "fix";
  const key = `playbook-${cmdSlug}-${id.slice(0, 4)}`;
  return key.slice(0, 64).replace(/[^a-z0-9._-]+/g, "-").replace(/-+$/g, "");
}

function buildSuggestedTitle(invocation: string): string {
  const short = String(invocation || "").trim().replace(/\s+/g, " ").slice(0, 56);
  return short ? `Fix: ${short}` : "Verified Fix Playbook";
}

function buildSuggestedBody(opts: {
  invocation: string;
  errorSnippet: string;
  editedFiles: string[];
  shortId: string;
  stepIndex: number;
}): string {
  const fileLine =
    opts.editedFiles.length > 0
      ? opts.editedFiles.map((f) => `\`${f}\``).join(", ")
      : "(command/config adjustment)";
  return [
    `**Trigger:** \`${opts.invocation}\` — \`${opts.errorSnippet.slice(0, 200)}\``,
    "",
    "**Verified fix:**",
    `- Files updated: ${fileLine}`,
    `- Re-ran \`${opts.invocation}\` → passed (exit 0)`,
    "",
    `**Source:** session \`${opts.shortId}\` (step \`#${opts.stepIndex}\`)`,
  ].join("\n");
}

export function minePlaybookCandidates(opts: {
  catalog: SessionEntry[];
  scopeLabels: Map<string, string>;
  savedPlaybookKeys: Set<string>;
  boardsHome?: string;
  maxSessions?: number;
  maxCandidates?: number;
  maxScanMs?: number;
}): { candidates: PlaybookCandidate[]; totalCandidates: number; dismissedCount: number } {
  const boardsHome = opts.boardsHome || "";
  const maxSessions = opts.maxSessions ?? 30;
  const maxCandidates = opts.maxCandidates ?? 12;
  const maxScanMs = opts.maxScanMs ?? 1200;

  const dismissed = loadDismissedPlaybooks(boardsHome);
  const dismissedCount = dismissed.size;

  const recentSessions = opts.catalog
    .filter((s) => !s.isChild)
    .sort((a, b) => b.updatedMs - a.updatedMs)
    .slice(0, maxSessions);

  const budget = createScanBudget(undefined, maxScanMs);
  const clustered = new Map<string, PlaybookCandidate>();

  for (const entry of recentSessions) {
    if (Date.now() - budget.startedAtMs > budget.maxScanMs) break;
    const doc = extractSessionTraceDoc(entry, budget);
    if (doc.errorEvents.length === 0 || doc.passEvents.length === 0) continue;

    const rawScopeKey = entry.scopeKey.kind !== "unresolved" ? formatScopeKey(entry.scopeKey) : "global";
    const scopeLabel = opts.scopeLabels.get(rawScopeKey) || (rawScopeKey === "global" ? "Global" : rawScopeKey);

    for (const err of doc.errorEvents) {
      const pass = doc.passEvents.find((p) => p.stepIndex > err.stepIndex && p.commandKey === err.commandKey);
      if (!pass) continue;

      const sigHash = crypto
        .createHash("sha256")
        .update(`${err.commandKey}\n${normalizeErrorSignature(err.errorSnippet)}`)
        .digest("hex")
        .slice(0, 12);

      if (dismissed.has(sigHash)) continue;
      const suggestedKey = buildSuggestedKey(err.invocation, sigHash);
      if (opts.savedPlaybookKeys.has(suggestedKey)) continue;

      const editedFiles: string[] = [];
      const seenFiles = new Set<string>();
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
              stepIndex: err.stepIndex,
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
        trigger: `${cleanInvocation} — ${cleanSnippet}`.slice(0, 180),
        errorSnippet: cleanSnippet,
        invocation: cleanInvocation,
        editedFiles,
        suggestedBody: buildSuggestedBody({
          invocation: cleanInvocation,
          errorSnippet: cleanSnippet,
          editedFiles,
          shortId: entry.shortId,
          stepIndex: err.stepIndex,
        }),
        scopeKey: rawScopeKey,
        scopeLabel,
        occurrences: 1,
        sessionId: entry.sessionId,
        shortId: entry.shortId,
        stepIndex: err.stepIndex,
        updatedMs: entry.updatedMs,
      });
    }
  }

  const allSorted = [...clustered.values()].sort(
    (a, b) => b.occurrences - a.occurrences || b.updatedMs - a.updatedMs,
  );
  const totalCandidates = allSorted.length;
  const candidates = allSorted.slice(0, maxCandidates);

  return { candidates, totalCandidates, dismissedCount };
}
