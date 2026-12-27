import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps/app-with-deps";

interface BoardSourceRef {
  client: string;
  conversationId: string;
  step?: number;
}

interface BoardEntryView {
  key: string;
  title: string;
  body: string;
  revision: string;
  updatedAt: number;
  expiresAt?: number;
  isExpired?: boolean;
  bytes: number;
  estTokens: number;
  source?: BoardSourceRef;
  filePath: string;
  scopeKey: string;
  scopeLabel: string;
}

interface BoardSummaryView {
  scopeKey: string;
  label: string;
  dirName: string;
  editable: boolean;
  entryCount: number;
  expiredCount?: number;
  totalBytes: number;
  estTokens: number;
  snapshotMode: "empty" | "inline" | "index";
  entries: BoardEntryView[];
}

interface SessionPreviewView {
  sessionId: string;
  shortId: string;
  title: string;
  updatedMs: number;
  client: string;
  stepCount: number;
}

interface ProjectArchiveView {
  label: string;
  scopeKey: string;
  sessionCount: number;
  latestUpdatedMs: number;
  workspaces?: string[];
  hasCustomLabel?: boolean;
  recentSessions?: SessionPreviewView[];
}

interface SessionInspectResult {
  sessionId: string;
  mode: string;
  text: string;
  isError: boolean;
  durationMs: number;
  bytes: number;
  estTokens: number;
}

interface LatencyStatsView {
  count: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
}

interface TelemetryEventView {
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

interface SavingsBreakdownView {
  archiveHitCount?: number;
  archiveSentTokens?: number;
  archiveDistillationTokens: number;
  archiveRawBytes: number;
  blackboardHitCount: number;
  blackboardHitTokens: number;
}

interface PlaybookCandidateView {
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

interface DashboardStateView {
  generatedAt: string;
  boardsHome: string;
  currentScope: string;
  inlineBoardCapBytes: number;
  totalEntries: number;
  totalExpiredEntries?: number;
  boards: BoardSummaryView[];
  playbooks?: {
    saved: BoardEntryView[];
    candidates: PlaybookCandidateView[];
    totalCandidates?: number;
    dismissedCount: number;
  };
  archive: {
    totalSessions: number;
    clientCounts: Record<string, number>;
    coverageLabel: string;
    projects: ProjectArchiveView[];
  };
  backends: {
    nodeVersion: string;
    sqliteBackend: string;
    rgAvailable: boolean;
    ftsIndex?: { available: boolean; indexedSessions: number; sizeBytes: number };
  };
  baselineTokens: {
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
  };
  telemetry: {
    totalEvents: number;
    hookCount: number;
    toolCount: number;
    errorCount: number;
    incompleteCount: number;
    totalEstTokens: number;
    hookEstTokens: number;
    toolEstTokens: number;
    todayEstTokens: number;
    totalSavedEstTokens?: number;
    todaySavedEstTokens?: number;
    totalHits?: number;
    todayHits?: number;
    totalRawBytes?: number;
    savingsBreakdown?: SavingsBreakdownView;
    hookLatency: LatencyStatsView;
    toolLatency: LatencyStatsView;
    byTool: Array<{
      name: string;
      count: number;
      avgMs: number;
      p95Ms: number;
      totalEstTokens: number;
      errors: number;
    }>;
    byDay: Array<{ date: string; calls: number; estTokens: number; savedEstTokens?: number }>;
    recentEvents: TelemetryEventView[];
  };
}

interface SearchPlaygroundResult {
  text: string;
  isError: boolean;
  durationMs: number;
  bytes: number;
  estTokens: number;
}

type TabId = "overview" | "memory" | "playbooks" | "telemetry" | "archive";

const TAB_DEFS: Array<{ id: TabId; label: string }> = [
  { id: "overview", label: "Overview & Costs" },
  { id: "memory", label: "Shared Memory" },
  { id: "playbooks", label: "Playbooks" },
  { id: "telemetry", label: "Latency & Audit" },
  { id: "archive", label: "Archive & Search" },
];

const LIVE_INTERVAL_KEY = "agy-recall:live-ms";

const LIVE_INTERVAL_OPTIONS: Array<{ ms: number; label: string }> = [
  { ms: 5000, label: "Live: 5s" },
  { ms: 10000, label: "Live: 10s" },
  { ms: 30000, label: "Live: 30s" },
  { ms: 0, label: "Live: Off" },
];

function readStorageNumber(key: string, fallback: number): number {
  try {
    const raw = window.localStorage.getItem(key);
    if (raw === null || raw.trim() === "") return fallback;
    const num = Number(raw);
    return Number.isFinite(num) && num >= 0 ? num : fallback;
  } catch {
    return fallback;
  }
}

function writeStorageNumber(key: string, value: number): void {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    // Ignore storage restriction inside sandboxed iframes
  }
}

let state: DashboardStateView | null = null;
let activeTab: TabId = "overview";
let selectedScopeFilter = "all";
let memoryQuery = "";
let statusBanner: { kind: "ok" | "err" | "warn"; text: string } | null = null;
let lastSearchResult: SearchPlaygroundResult | null = null;
let isBusy = false;
let isSilentRefreshing = false;
let currentConversationId = "";
let liveIntervalMs = readStorageNumber(LIVE_INTERVAL_KEY, 10000);
if (!LIVE_INTERVAL_OPTIONS.some((o) => o.ms === liveIntervalMs)) {
  liveIntervalMs = 10000;
}
let liveTimerId: number | null = null;

let deleteTarget: { scopeKey: string; key: string; expectedRevision: string } | null = null;
let editingEntry: { scopeKey: string; key: string; expectedRevision: string } | null = null;
let renameTarget: ProjectArchiveView | null = null;
let inspectSelectedSessionId = "";

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number | boolean | undefined>,
  children?: Array<Node | string | null | undefined>,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === false) continue;
      if (v === true) {
        node.setAttribute(k, "");
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  if (children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
  }
  return node;
}

function fmtNum(n: number): string {
  return Number.isFinite(n) ? n.toLocaleString() : "0";
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function fmtUsd(tokens: number, ratePer1M: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0 || !Number.isFinite(ratePer1M) || ratePer1M <= 0) {
    return "$0.00";
  }
  const usd = (tokens / 1_000_000) * ratePer1M;
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function fmtRelative(ms: number): string {
  if (!ms || ms <= 0) return "—";
  const sec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

function fmtShortTs(iso: string): string {
  const d = Date.parse(iso);
  if (Number.isNaN(d)) return iso;
  const dt = new Date(d);
  const mm = String(dt.getMonth() + 1).padStart(2, "0");
  const dd = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mi = String(dt.getMinutes()).padStart(2, "0");
  const ss = String(dt.getSeconds()).padStart(2, "0");
  return `${mm}-${dd} ${hh}:${mi}:${ss}`;
}

function setBanner(kind: "ok" | "err" | "warn", text: string): void {
  statusBanner = { kind, text };
}

function buildAppShell(): {
  root: HTMLElement;
  subtitle: HTMLElement;
  liveDot: HTMLElement;
  liveSelect: HTMLSelectElement;
  refreshBtn: HTMLButtonElement;
  tabButtons: Map<TabId, HTMLButtonElement>;
  tabPanels: Map<TabId, HTMLElement>;
  entryDialog: HTMLDialogElement;
  entryDialogTitle: HTMLElement;
  entryScopeSelect: HTMLSelectElement;
  entryKeyInput: HTMLInputElement;
  entryTitleInput: HTMLInputElement;
  entryTtlInput: HTMLInputElement;
  entryBodyInput: HTMLTextAreaElement;
  entryFormError: HTMLElement;
  deleteDialog: HTMLDialogElement;
  deleteDialogText: HTMLElement;
  clearDialog: HTMLDialogElement;
  pruneDialog: HTMLDialogElement;
  pruneDialogText: HTMLElement;
  renameDialog: HTMLDialogElement;
  renameDialogMeta: HTMLElement;
  renameLabelInput: HTMLInputElement;
  renameResetBtn: HTMLButtonElement;
  renameFormError: HTMLElement;
  inspectorDialog: HTMLDialogElement;
  inspectorTitle: HTMLElement;
  inspectorMeta: HTMLElement;
  inspectorSessionList: HTMLElement;
  inspectorModeSelect: HTMLSelectElement;
  inspectorOutputBox: HTMLElement;
} {
  const root = el("div", { class: "app" });

  const subtitle = el("span", { class: "brand-subtitle" }, ["Loading shared memory state..."]);
  const liveDot = el("span", {
    class: `live-dot${liveIntervalMs > 0 ? " is-active" : ""}`,
    "aria-hidden": "true",
  });
  const liveSelect = el("select", {
    class: "select live-select",
    "aria-label": "Auto-refresh interval",
    title: "Auto-refresh dashboard telemetry",
  }, LIVE_INTERVAL_OPTIONS.map((opt) =>
    el("option", { value: String(opt.ms), selected: opt.ms === liveIntervalMs }, [opt.label]),
  ));
  liveSelect.addEventListener("change", () => {
    const nextMs = Number(liveSelect.value);
    liveIntervalMs = Number.isFinite(nextMs) && nextMs >= 0 ? nextMs : 0;
    writeStorageNumber(LIVE_INTERVAL_KEY, liveIntervalMs);
    syncLiveTimer();
  });
  const liveControl = el("div", { class: "live-control" }, [liveDot, liveSelect]);
  const refreshBtn = el("button", { type: "button", class: "btn btn-sm" }, ["Refresh"]);
  const newBtn = el("button", { type: "button", class: "btn btn-sm btn-primary" }, ["+ New Entry"]);

  const header = el("header", { class: "app-header" }, [
    el("div", { class: "brand" }, [
      el("h1", { class: "brand-title" }, ["agy-recall Dashboard"]),
      subtitle,
    ]),
    el("div", { class: "header-actions" }, [liveControl, newBtn, refreshBtn]),
  ]);
  root.appendChild(header);

  const tablist = el("div", { class: "tablist", role: "tablist", "aria-label": "Dashboard sections" });
  const tabButtons = new Map<TabId, HTMLButtonElement>();
  const tabPanels = new Map<TabId, HTMLElement>();

  for (const def of TAB_DEFS) {
    const btn = el("button", {
      type: "button",
      role: "tab",
      id: `tab-${def.id}`,
      class: "tab-btn",
      "aria-selected": def.id === activeTab ? "true" : "false",
      tabindex: def.id === activeTab ? "0" : "-1",
    }, [def.label]);

    btn.addEventListener("click", () => selectTab(def.id, false));
    btn.addEventListener("keydown", (e) => {
      const idx = TAB_DEFS.findIndex((t) => t.id === def.id);
      if (e.key === "ArrowRight") {
        e.preventDefault();
        const next = TAB_DEFS[(idx + 1) % TAB_DEFS.length]!;
        selectTab(next.id, true);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        const prev = TAB_DEFS[(idx - 1 + TAB_DEFS.length) % TAB_DEFS.length]!;
        selectTab(prev.id, true);
      } else if (e.key === "Home") {
        e.preventDefault();
        selectTab(TAB_DEFS[0]!.id, true);
      } else if (e.key === "End") {
        e.preventDefault();
        selectTab(TAB_DEFS[TAB_DEFS.length - 1]!.id, true);
      }
    });

    tablist.appendChild(btn);
    tabButtons.set(def.id, btn);
  }
  root.appendChild(tablist);

  for (const def of TAB_DEFS) {
    const panel = el("section", {
      role: "tabpanel",
      id: `panel-${def.id}`,
      "aria-labelledby": `tab-${def.id}`,
      hidden: def.id !== activeTab,
    });
    root.appendChild(panel);
    tabPanels.set(def.id, panel);
  }

  // Native modal: create/edit blackboard entry
  const entryDialogTitle = el("h1", { id: "entry-dialog-title", class: "dialog-title" }, ["New Memory Entry"]);
  const entryScopeSelect = el("select", { id: "entry-scope", class: "select", required: true });
  const entryKeyInput = el("input", {
    id: "entry-key",
    class: "input",
    type: "text",
    placeholder: "e.g. build-command",
    pattern: "[a-z0-9][a-z0-9._-]{0,63}",
    required: true,
    autofocus: true,
  });
  const entryTitleInput = el("input", {
    id: "entry-title",
    class: "input",
    type: "text",
    placeholder: "Optional short title",
  });
  const entryTtlInput = el("input", {
    id: "entry-ttl",
    class: "input",
    type: "number",
    min: "0",
    max: "3650",
    step: "any",
    placeholder: "Never (leave blank or 0 to clear)",
  });
  const entryBodyInput = el("textarea", {
    id: "entry-body",
    class: "textarea",
    placeholder: "Markdown content (keep concise; never store secrets)",
    required: true,
  });
  const entryFormError = el("div", { class: "status-banner is-err", hidden: true });

  const entryCancelBtn = el("button", { type: "button", class: "btn" }, ["Cancel"]);
  const entrySaveBtn = el("button", { type: "submit", class: "btn btn-primary" }, ["Save Entry"]);

  const entryForm = el("form", { class: "dialog-body" }, [
    entryDialogTitle,
    entryFormError,
    el("div", { class: "form-field" }, [
      el("label", { for: "entry-scope" }, ["Scope"]),
      entryScopeSelect,
    ]),
    el("div", { class: "form-field" }, [
      el("label", { for: "entry-key" }, ["Key (lowercase slug: a-z, 0-9, '.', '_', '-')"]),
      entryKeyInput,
    ]),
    el("div", { class: "form-field" }, [
      el("label", { for: "entry-title" }, ["Title (optional)"]),
      entryTitleInput,
    ]),
    el("div", { class: "form-field" }, [
      el("label", { for: "entry-ttl" }, ["TTL in days (optional, for temporary handoffs)"]),
      entryTtlInput,
    ]),
    el("div", { class: "form-field" }, [
      el("label", { for: "entry-body" }, ["Body (Markdown)"]),
      entryBodyInput,
    ]),
    el("div", { class: "dialog-actions" }, [entryCancelBtn, entrySaveBtn]),
  ]);

  const entryDialog = el("dialog", { id: "entry-dialog", "aria-labelledby": "entry-dialog-title" }, [entryForm]);
  entryCancelBtn.addEventListener("click", () => {
    entryDialog.returnValue = "cancel";
    entryDialog.close();
  });
  entryDialog.addEventListener("close", () => {
    entryDialog.returnValue = "";
    editingEntry = null;
    entryFormError.hidden = true;
    entryScopeSelect.disabled = false;
    entryKeyInput.disabled = false;
  });
  entryForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    entryFormError.hidden = true;
    const scopeKey = editingEntry ? editingEntry.scopeKey : entryScopeSelect.value;
    const key = (editingEntry ? editingEntry.key : entryKeyInput.value).trim().toLowerCase();
    const title = entryTitleInput.value.trim();
    const body = entryBodyInput.value.trim();
    const rawTtl = entryTtlInput.value.trim();
    const parsedTtl = rawTtl !== "" ? Number(rawTtl) : undefined;
    if (!scopeKey || !key || !body) {
      entryFormError.textContent = "Scope, key, and body are required.";
      entryFormError.hidden = false;
      return;
    }
    if (parsedTtl !== undefined && (!Number.isFinite(parsedTtl) || parsedTtl < 0 || parsedTtl > 3650)) {
      entryFormError.textContent = "TTL must be between 0 and 3650 days.";
      entryFormError.hidden = false;
      return;
    }
    entrySaveBtn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: "dashboard_save_entry",
        arguments: {
          scopeKey,
          key,
          title,
          body,
          ...(parsedTtl !== undefined ? { ttlDays: parsedTtl } : {}),
          ...(editingEntry ? { expectedRevision: editingEntry.expectedRevision } : {}),
        },
      });
      const sc = res.structuredContent as { ok?: boolean; message?: string; state?: DashboardStateView } | undefined;
      if (sc?.state) state = sc.state;
      if (res.isError || sc?.ok === false) {
        entryFormError.textContent = sc?.message || "Failed to save entry.";
        entryFormError.hidden = false;
        renderAll();
        return;
      }
      setBanner("ok", sc?.message || `Saved "${key}".`);
      entryDialog.returnValue = "saved";
      entryDialog.close();
      renderAll();
    } catch (err) {
      entryFormError.textContent = err instanceof Error ? err.message : String(err);
      entryFormError.hidden = false;
    } finally {
      entrySaveBtn.disabled = false;
    }
  });

  // Native modal: delete confirmation (autofocus on Cancel)
  const deleteDialogText = el("p", { style: "margin:0;color:var(--fg-secondary);" }, []);
  const deleteForm = el("form", { method: "dialog", class: "dialog-body" }, [
    el("h1", { id: "delete-dialog-title", class: "dialog-title" }, ["Delete memory entry?"]),
    deleteDialogText,
    el("div", { class: "dialog-actions" }, [
      el("button", { type: "submit", value: "cancel", class: "btn", autofocus: true }, ["Cancel"]),
      el("button", { type: "submit", value: "delete", class: "btn btn-danger" }, ["Delete"]),
    ]),
  ]);
  const deleteDialog = el("dialog", { id: "delete-dialog", "aria-labelledby": "delete-dialog-title" }, [deleteForm]);
  deleteDialog.addEventListener("close", async () => {
    const choice = deleteDialog.returnValue;
    deleteDialog.returnValue = "";
    const target = deleteTarget;
    deleteTarget = null;
    if (choice !== "delete" || !target) return;
    isBusy = true;
    renderAll();
    try {
      const res = await app.callServerTool({
        name: "dashboard_delete_entry",
        arguments: target,
      });
      const sc = res.structuredContent as { ok?: boolean; message?: string; state?: DashboardStateView } | undefined;
      if (sc?.state) state = sc.state;
      setBanner(res.isError || sc?.ok === false ? "err" : "ok", sc?.message || `Deleted "${target.key}".`);
    } catch (err) {
      setBanner("err", err instanceof Error ? err.message : String(err));
    } finally {
      isBusy = false;
      renderAll();
    }
  });

  // Native modal: clear telemetry confirmation
  const clearForm = el("form", { method: "dialog", class: "dialog-body" }, [
    el("h1", { id: "clear-dialog-title", class: "dialog-title" }, ["Clear telemetry log?"]),
    el("p", { style: "margin:0;color:var(--fg-secondary);" }, [
      "This removes all recorded latency and token audit events from telemetry.jsonl. Shared memory entries are not affected.",
    ]),
    el("div", { class: "dialog-actions" }, [
      el("button", { type: "submit", value: "cancel", class: "btn", autofocus: true }, ["Cancel"]),
      el("button", { type: "submit", value: "clear", class: "btn btn-danger" }, ["Clear Log"]),
    ]),
  ]);
  const clearDialog = el("dialog", { id: "clear-dialog", "aria-labelledby": "clear-dialog-title" }, [clearForm]);
  clearDialog.addEventListener("close", async () => {
    const choice = clearDialog.returnValue;
    clearDialog.returnValue = "";
    if (choice !== "clear") return;
    isBusy = true;
    renderAll();
    try {
      const res = await app.callServerTool({ name: "dashboard_clear_telemetry", arguments: {} });
      const sc = res.structuredContent as { state?: DashboardStateView } | undefined;
      if (sc?.state) state = sc.state;
      setBanner("ok", "Telemetry log cleared.");
    } catch (err) {
      setBanner("err", err instanceof Error ? err.message : String(err));
    } finally {
      isBusy = false;
      renderAll();
    }
  });

  newBtn.addEventListener("click", () => openEntryModal(null));
  refreshBtn.addEventListener("click", () => void refreshState());

  // Native modal: rename project display label
  const renameDialogMeta = el("div", { class: "card-meta" }, []);
  const renameLabelInput = el("input", {
    id: "rename-label-input",
    class: "input",
    type: "text",
    maxlength: 80,
    placeholder: "e.g. Crossplane",
    autofocus: true,
  });
  const renameFormError = el("div", { class: "status-banner is-err", hidden: true });
  const renameResetBtn = el("button", { type: "button", class: "btn" }, ["Reset to Auto"]);
  const renameCancelBtn = el("button", { type: "button", class: "btn" }, ["Cancel"]);
  const renameSaveBtn = el("button", { type: "submit", class: "btn btn-primary" }, ["Save Name"]);

  const renameForm = el("form", { class: "dialog-body" }, [
    el("h1", { id: "rename-dialog-title", class: "dialog-title" }, ["Rename Project Label"]),
    renameDialogMeta,
    renameFormError,
    el("div", { class: "form-field" }, [
      el("label", { for: "rename-label-input" }, ["Display name (shown across all dashboard tabs)"]),
      renameLabelInput,
    ]),
    el("div", { class: "dialog-actions" }, [renameResetBtn, renameCancelBtn, renameSaveBtn]),
  ]);
  const renameDialog = el("dialog", { id: "rename-dialog", "aria-labelledby": "rename-dialog-title" }, [renameForm]);

  const submitRename = async (label: string) => {
    if (!renameTarget) return;
    renameFormError.hidden = true;
    renameSaveBtn.disabled = true;
    renameResetBtn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: "dashboard_rename_scope",
        arguments: { scopeKey: renameTarget.scopeKey, label },
      });
      const sc = res.structuredContent as { ok?: boolean; message?: string; state?: DashboardStateView } | undefined;
      if (sc?.state) state = sc.state;
      if (res.isError || sc?.ok === false) {
        renameFormError.textContent = sc?.message || "Failed to rename project.";
        renameFormError.hidden = false;
        return;
      }
      setBanner("ok", sc?.message || "Project label updated.");
      renameDialog.returnValue = "saved";
      renameDialog.close();
      renderAll();
    } catch (err) {
      renameFormError.textContent = err instanceof Error ? err.message : String(err);
      renameFormError.hidden = false;
    } finally {
      renameSaveBtn.disabled = false;
      renameResetBtn.disabled = false;
    }
  };

  renameCancelBtn.addEventListener("click", () => {
    renameDialog.returnValue = "cancel";
    renameDialog.close();
  });
  renameResetBtn.addEventListener("click", () => void submitRename(""));
  renameForm.addEventListener("submit", (e) => {
    e.preventDefault();
    void submitRename(renameLabelInput.value.trim());
  });
  renameDialog.addEventListener("close", () => {
    renameDialog.returnValue = "";
    renameTarget = null;
    renameFormError.hidden = true;
  });

  root.appendChild(entryDialog);
  root.appendChild(deleteDialog);
  root.appendChild(clearDialog);
  root.appendChild(renameDialog);

  // Native modal: zero-token Session Inspector
  const inspectorTitle = el("h1", { id: "inspector-dialog-title", class: "dialog-title" }, ["Session Inspector"]);
  const inspectorMeta = el("div", { class: "card-meta" }, []);
  const inspectorModeSelect = el("select", { class: "select", "aria-label": "Inspect mode" }, [
    el("option", { value: "digest" }, ["digest"]),
    el("option", { value: "artifacts" }, ["artifacts"]),
    el("option", { value: "turns" }, ["turns"]),
    el("option", { value: "swarm" }, ["swarm"]),
  ]);
  const inspectorSessionList = el("div", { class: "pill-row" }, []);
  const inspectorOutputBox = el("div", { class: "panel-inner" }, []);
  const inspectorCloseBtn = el("button", { type: "button", class: "btn", autofocus: true }, ["Close"]);

  const inspectorBody = el("div", { class: "dialog-body" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [inspectorTitle, inspectorMeta]),
      el("div", { class: "header-actions" }, [inspectorModeSelect, inspectorCloseBtn]),
    ]),
    inspectorSessionList,
    inspectorOutputBox,
  ]);
  const inspectorDialog = el("dialog", {
    id: "inspector-dialog",
    "aria-labelledby": "inspector-dialog-title",
    style: "max-width:min(760px,calc(100vw - 24px));",
  }, [inspectorBody]);

  inspectorCloseBtn.addEventListener("click", () => {
    inspectorDialog.returnValue = "close";
    inspectorDialog.close();
  });
  inspectorDialog.addEventListener("close", () => {
    inspectorDialog.returnValue = "";
    inspectSelectedSessionId = "";
  });
  inspectorModeSelect.addEventListener("change", () => {
    if (inspectSelectedSessionId) {
      void loadInspectedSession(inspectSelectedSessionId);
    }
  });

  root.appendChild(inspectorDialog);

  // Native modal: prune expired handoffs confirmation
  const pruneDialogText = el("p", { style: "margin:0;color:var(--fg-secondary);" }, []);
  const pruneForm = el("form", { method: "dialog", class: "dialog-body" }, [
    el("h1", { id: "prune-dialog-title", class: "dialog-title" }, ["Prune expired handoffs?"]),
    pruneDialogText,
    el("div", { class: "dialog-actions" }, [
      el("button", { type: "submit", value: "cancel", class: "btn", autofocus: true }, ["Cancel"]),
      el("button", { type: "submit", value: "prune", class: "btn btn-danger" }, ["Prune Expired"]),
    ]),
  ]);
  const pruneDialog = el("dialog", { id: "prune-dialog", "aria-labelledby": "prune-dialog-title" }, [pruneForm]);
  pruneDialog.addEventListener("close", async () => {
    const choice = pruneDialog.returnValue;
    pruneDialog.returnValue = "";
    if (choice !== "prune") return;
    isBusy = true;
    renderAll();
    try {
      const res = await app.callServerTool({ name: "dashboard_prune_expired", arguments: {} });
      const sc = res.structuredContent as { message?: string; state?: DashboardStateView } | undefined;
      if (sc?.state) state = sc.state;
      setBanner(res.isError ? "err" : "ok", sc?.message || "Pruned expired entries.");
    } catch (err) {
      setBanner("err", err instanceof Error ? err.message : String(err));
    } finally {
      isBusy = false;
      renderAll();
    }
  });
  root.appendChild(pruneDialog);
  document.body.replaceChildren(root);

  return {
    root,
    subtitle,
    liveDot,
    liveSelect,
    refreshBtn,
    tabButtons,
    tabPanels,
    entryDialog,
    entryDialogTitle,
    entryScopeSelect,
    entryKeyInput,
    entryTitleInput,
    entryTtlInput,
    entryBodyInput,
    entryFormError,
    deleteDialog,
    deleteDialogText,
    clearDialog,
    pruneDialog,
    pruneDialogText,
    renameDialog,
    renameDialogMeta,
    renameLabelInput,
    renameResetBtn,
    renameFormError,
    inspectorDialog,
    inspectorTitle,
    inspectorMeta,
    inspectorSessionList,
    inspectorModeSelect,
    inspectorOutputBox,
  };
}

const app = new App({ name: "agy-recall-dashboard", version: "0.2.0" }, {});
const ui = buildAppShell();

function selectTab(id: TabId, moveFocus: boolean): void {
  activeTab = id;
  for (const def of TAB_DEFS) {
    const btn = ui.tabButtons.get(def.id)!;
    const panel = ui.tabPanels.get(def.id)!;
    const selected = def.id === id;
    btn.setAttribute("aria-selected", selected ? "true" : "false");
    btn.setAttribute("tabindex", selected ? "0" : "-1");
    panel.hidden = !selected;
    if (selected && moveFocus) {
      btn.focus();
      btn.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  }
}

async function loadInspectedSession(sessionId: string): Promise<void> {
  inspectSelectedSessionId = sessionId;
  ui.inspectorOutputBox.replaceChildren(
    el("div", { class: "empty-state" }, [`Loading ${ui.inspectorModeSelect.value} for ${sessionId.slice(0, 8)}...`]),
  );
  for (const btn of ui.inspectorSessionList.querySelectorAll("button")) {
    btn.setAttribute("aria-pressed", btn.getAttribute("data-session-id") === sessionId ? "true" : "false");
  }
  try {
    const res = await app.callServerTool({
      name: "dashboard_read_session",
      arguments: {
        sessionId,
        mode: ui.inspectorModeSelect.value,
        maxChars: 8200,
      },
    });
    const sc = res.structuredContent as SessionInspectResult | undefined;
    if (!sc) {
      ui.inspectorOutputBox.replaceChildren(el("div", { class: "status-banner is-err" }, ["No session output returned."]));
      return;
    }
    ui.inspectorOutputBox.replaceChildren(
      el("div", { class: "pill-row" }, [
        el("span", { class: `badge ${sc.isError ? "badge-err" : "badge-ok"}` }, [sc.isError ? "error" : "0 model tokens"]),
        el("span", { class: "pill" }, [`${sc.durationMs} ms`]),
        el("span", { class: "pill" }, [`${fmtBytes(sc.bytes)} (~${fmtNum(sc.estTokens)} tok if sent to model)`]),
      ]),
      el("pre", { class: "search-output" }, [sc.text]),
    );
  } catch (err) {
    ui.inspectorOutputBox.replaceChildren(
      el("div", { class: "status-banner is-err" }, [err instanceof Error ? err.message : String(err)]),
    );
  }
}

function openInspectorModal(project: ProjectArchiveView): void {
  const sessions = project.recentSessions || [];
  ui.inspectorTitle.textContent = `Inspect: ${project.label}`;
  ui.inspectorMeta.textContent = `${project.sessionCount} session(s) · showing ${sessions.length} most recent · 0 model tokens`;
  ui.inspectorModeSelect.value = "digest";
  ui.inspectorSessionList.replaceChildren();
  ui.inspectorOutputBox.replaceChildren();

  if (sessions.length === 0) {
    ui.inspectorOutputBox.appendChild(el("div", { class: "empty-state" }, ["No recent sessions available."]));
  } else {
    for (const s of sessions) {
      const btn = el("button", {
        type: "button",
        class: "pill pill-btn",
        "data-session-id": s.sessionId,
        "aria-pressed": "false",
        title: `${s.sessionId} · ${s.client} · ${s.stepCount} steps`,
      }, [`${s.shortId}: ${s.title.slice(0, 28)} (${fmtRelative(s.updatedMs)})`]);
      btn.addEventListener("click", () => void loadInspectedSession(s.sessionId));
      ui.inspectorSessionList.appendChild(btn);
    }
    void loadInspectedSession(sessions[0]!.sessionId);
  }
  ui.inspectorDialog.showModal();
}

function getScopeOptions(): Array<{ value: string; label: string }> {
  if (!state) return [{ value: "global", label: "Global" }];
  const map = new Map<string, string>();
  map.set("global", "Global (all projects)");
  for (const b of state.boards) {
    if (b.editable && !map.has(b.scopeKey)) {
      map.set(b.scopeKey, `${b.label} (${b.scopeKey.slice(0, 18)})`);
    }
  }
  for (const p of state.archive.projects) {
    if (p.scopeKey !== "unresolved" && !map.has(p.scopeKey)) {
      map.set(p.scopeKey, `${p.label} (${p.scopeKey.slice(0, 18)})`);
    }
  }
  return [...map.entries()].map(([value, label]) => ({ value, label }));
}

function openEntryModal(
  entry: BoardEntryView | null,
  prefill?: { scopeKey?: string; key?: string; title?: string; body?: string },
): void {
  ui.entryScopeSelect.replaceChildren();
  for (const opt of getScopeOptions()) {
    ui.entryScopeSelect.appendChild(el("option", { value: opt.value }, [opt.label]));
  }
  ui.entryFormError.hidden = true;

  if (entry) {
    editingEntry = {
      scopeKey: entry.scopeKey,
      key: entry.key,
      expectedRevision: entry.revision,
    };
    ui.entryDialogTitle.textContent = `Edit "${entry.key}"`;
    ui.entryScopeSelect.value = entry.scopeKey;
    ui.entryScopeSelect.disabled = true;
    ui.entryKeyInput.value = entry.key;
    ui.entryKeyInput.disabled = true;
    ui.entryTitleInput.value = entry.title === entry.key ? "" : entry.title;
    ui.entryTtlInput.value = "";
    ui.entryTtlInput.placeholder =
      entry.expiresAt !== undefined
        ? `Keep current (${new Date(entry.expiresAt).toISOString().slice(0, 10)}), or 0 to clear`
        : "Never (leave blank or 0 to clear)";
    ui.entryBodyInput.value = entry.body;
  } else {
    editingEntry = null;
    ui.entryDialogTitle.textContent = prefill?.key?.startsWith("playbook-")
      ? "Save Playbook"
      : "New Memory Entry";
    ui.entryScopeSelect.disabled = false;
    if (prefill?.scopeKey && ui.entryScopeSelect.querySelector(`option[value="${CSS.escape(prefill.scopeKey)}"]`)) {
      ui.entryScopeSelect.value = prefill.scopeKey;
    } else if (selectedScopeFilter !== "all" && ui.entryScopeSelect.querySelector(`option[value="${CSS.escape(selectedScopeFilter)}"]`)) {
      ui.entryScopeSelect.value = selectedScopeFilter;
    } else if (state?.currentScope && ui.entryScopeSelect.querySelector(`option[value="${CSS.escape(state.currentScope)}"]`)) {
      ui.entryScopeSelect.value = state.currentScope;
    } else {
      ui.entryScopeSelect.value = "global";
    }
    ui.entryKeyInput.value = prefill?.key ?? "";
    ui.entryKeyInput.disabled = false;
    ui.entryTitleInput.value = prefill?.title ?? "";
    ui.entryTtlInput.value = "";
    ui.entryTtlInput.placeholder = "Never (leave blank or 0 to clear)";
    ui.entryBodyInput.value = prefill?.body ?? "";
  }
  ui.entryDialog.showModal();
}

function renderBannerNode(): HTMLElement | null {
  if (!statusBanner) return null;
  const cls =
    statusBanner.kind === "ok"
      ? "status-banner is-ok"
      : statusBanner.kind === "warn"
        ? "status-banner is-warn"
        : "status-banner is-err";
  return el("div", { class: cls }, [statusBanner.text]);
}

function renderOverviewPanel(): HTMLElement {
  const wrap = el("div", { class: "panel-inner" });
  const banner = renderBannerNode();
  if (banner) wrap.appendChild(banner);

  if (!state) {
    wrap.appendChild(el("div", { class: "empty-state" }, ["Waiting for agy-recall server data..."]));
    return wrap;
  }

  const t = state.telemetry;
  const b = state.baselineTokens;
  const breakdown = t.savingsBreakdown ?? {
    archiveHitCount: 0,
    archiveSentTokens: 0,
    archiveDistillationTokens: 0,
    archiveRawBytes: 0,
    blackboardHitCount: 0,
    blackboardHitTokens: 0,
  };
  const archiveHitCount = breakdown.archiveHitCount ?? 0;
  const archiveSentTokens = breakdown.archiveSentTokens ?? 0;
  const archiveRawTokens = breakdown.archiveRawBytes > 0 ? Math.ceil(breakdown.archiveRawBytes / 4) : 0;
  const totalHits = t.totalHits ?? archiveHitCount + breakdown.blackboardHitCount;
  const todayHits = t.todayHits ?? 0;
  const totalAvoidedTokens = t.totalSavedEstTokens ?? 0;
  const todaySavedTokens = t.todaySavedEstTokens ?? 0;
  const filterPct =
    archiveRawTokens > 0
      ? Math.round((breakdown.archiveDistillationTokens / archiveRawTokens) * 1000) / 10
      : null;

  const latencySub =
    t.toolLatency.count > 0 || t.hookLatency.count > 0
      ? `Hook p50: ${t.hookLatency.p50Ms}ms · Tool p95: ${t.toolLatency.p95Ms}ms`
      : "No calls recorded yet";

  wrap.appendChild(
    el("div", { class: "kpi-grid" }, [
      el("div", { class: "kpi-card is-savings" }, [
        el("span", { class: "kpi-label" }, ["Local Memory Hits"]),
        el("span", { class: "kpi-value" }, [fmtNum(totalHits)]),
        el("span", { class: "kpi-sub" }, [
          `~${fmtNum(totalAvoidedTokens)} tok avoided${filterPct !== null ? ` (${filterPct}% filtered)` : ""} · 24h: ${fmtNum(todayHits)} hits`,
        ]),
      ]),
      el("div", { class: "kpi-card" }, [
        el("span", { class: "kpi-label" }, ["Shared Entries"]),
        el("span", { class: "kpi-value" }, [fmtNum(state.totalEntries)]),
        el("span", { class: "kpi-sub" }, [`${state.boards.length} board(s) tracked`]),
      ]),
      el("div", { class: "kpi-card" }, [
        el("span", { class: "kpi-label" }, ["Indexed Sessions"]),
        el("span", { class: "kpi-value" }, [fmtNum(state.archive.totalSessions)]),
        el("span", { class: "kpi-sub" }, [state.archive.coverageLabel || "none"]),
      ]),
      el("div", { class: "kpi-card" }, [
        el("span", { class: "kpi-label" }, ["Median / p95 Latency"]),
        el("span", { class: "kpi-value" }, [
          t.toolLatency.count > 0 ? `${t.toolLatency.p50Ms}ms` : `${t.hookLatency.p50Ms}ms`,
        ]),
        el("span", { class: "kpi-sub" }, [latencySub]),
      ]),
      el("div", { class: "kpi-card" }, [
        el("span", { class: "kpi-label" }, ["Est. Token Spend (24h)"]),
        el("span", { class: "kpi-value" }, [`~${fmtNum(t.todayEstTokens)}`]),
        el("span", { class: "kpi-sub" }, [`Total logged: ~${fmtNum(t.totalEstTokens)} tok`]),
      ]),
    ]),
  );

  const savingsCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("h2", { class: "card-title" }, ["Local Memory Hits & Token Savings"]),
      el("span", { class: "badge badge-ok" }, [
        filterPct !== null ? `${filterPct}% filtered locally` : `${fmtNum(totalHits)} hit(s)`,
      ]),
    ]),
    el("dl", { class: "kv-list" }, [
      el("dt", {}, ["Archive hits (search_sessions / read_session)"]),
      el("dd", {}, [`${fmtNum(archiveHitCount)} hit(s)`]),
      el("dt", {}, ["Matched local transcripts (raw)"]),
      el("dd", {}, [`${fmtBytes(breakdown.archiveRawBytes)} (~${fmtNum(archiveRawTokens)} tok)`]),
      el("dt", {}, ["Distilled output sent to model"]),
      el("dd", {}, [`~${fmtNum(archiveSentTokens)} tok`]),
      el("dt", {}, ["Archive tokens kept off model"]),
      el("dd", {}, [
        `~${fmtNum(breakdown.archiveDistillationTokens)} tok${filterPct !== null ? ` (${filterPct}% reduction)` : ""}`,
      ]),
      el("dt", {}, ["Blackboard hits (SessionStart / board_read)"]),
      el("dd", {}, [
        `${fmtNum(breakdown.blackboardHitCount)} hit(s) (est. ~${fmtNum(breakdown.blackboardHitTokens)} tok)`,
      ]),
      el("dt", { style: "font-weight:600;color:var(--fg-primary);" }, ["Total tokens kept off model"]),
      el("dd", { style: "font-weight:700;color:var(--fg-success);" }, [
        `~${fmtNum(totalAvoidedTokens)} tok (24h: ~${fmtNum(todaySavedTokens)} tok)`,
      ]),
    ]),
    el("div", { class: "card-meta" }, [
      `Est. API value (at $1.25–$3.00 / 1M input tok): ${fmtUsd(totalAvoidedTokens, 1.25)} – ${fmtUsd(totalAvoidedTokens, 3.0)}`,
    ]),
  ]);
  wrap.appendChild(savingsCard);

  const overheadCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("h2", { class: "card-title" }, ["Fixed Token Overhead & Optimization"]),
      el("span", { class: "badge badge-ok" }, [`Saving ~${fmtNum(b.lazySavedEstTokens)} tok/turn`]),
    ]),
    el("dl", { class: "kv-list" }, [
      el("dt", {}, ["Rules file (rules/AGENTS.md)"]),
      el("dd", {}, [`${fmtBytes(b.rulesBytes)} (~${fmtNum(b.rulesEstTokens)} tok)`]),
      el("dt", {}, [`Eager MCP tool schemas (${b.eagerTools.join(", ") || "none"})`]),
      el("dd", {}, [`${fmtBytes(b.eagerSchemaBytes)} (~${fmtNum(b.eagerSchemaEstTokens)} tok)`]),
      el("dt", {}, [`Lazy MCP tool schemas (${b.lazyTools.join(", ") || "none"})`]),
      el("dd", {}, [`${fmtBytes(b.lazySchemaBytes)} (~${fmtNum(b.lazySavedEstTokens)} tok saved)`]),
      el("dt", {}, ["SessionStart inline board cap"]),
      el("dd", {}, [`${fmtBytes(b.inlineBoardCapBytes)} (max ~${fmtNum(b.inlineBoardCapEstTokens)} tok)`]),
      el("dt", {}, ["Total fixed baseline / turn"]),
      el("dd", {}, [`~${fmtNum(b.totalFixedEstTokens)} tok`]),
    ]),
  ]);
  wrap.appendChild(overheadCard);

  const backendCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("h2", { class: "card-title" }, ["Runtime Backends & Storage"]),
      el("span", { class: "card-meta" }, [`Updated ${fmtShortTs(state.generatedAt)}`]),
    ]),
    el("div", { class: "pill-row" }, [
      el("span", { class: "pill" }, [`Node ${state.backends.nodeVersion}`]),
      el("span", { class: "pill" }, [`SQLite: ${state.backends.sqliteBackend}`]),
      el("span", { class: "pill" }, [
        `ripgrep: ${state.backends.rgAvailable ? "enabled" : "JS fallback"}`,
      ]),
      el("span", { class: "pill" }, [
        state.backends.ftsIndex?.available
          ? `FTS5: ${state.backends.ftsIndex.indexedSessions} sessions (${fmtBytes(state.backends.ftsIndex.sizeBytes)})`
          : "FTS5: unavailable",
      ]),
      el("span", { class: "pill" }, [`Errors: ${t.errorCount}`]),
      el("span", { class: "pill" }, [`Incomplete scans: ${t.incompleteCount}`]),
    ]),
    el("div", { class: "card-meta" }, [
      "Boards path: ",
      el("span", { class: "code-inline" }, [state.boardsHome]),
    ]),
  ]);
  wrap.appendChild(backendCard);

  return wrap;
}

function renderMemoryPanel(): HTMLElement {
  const wrap = el("div", { class: "panel-inner" });
  const banner = renderBannerNode();
  if (banner) wrap.appendChild(banner);

  if (!state) {
    wrap.appendChild(el("div", { class: "empty-state" }, ["Loading shared memory boards..."]));
    return wrap;
  }

  // Scope filter pills
  const pillRow = el("div", { class: "pill-row" });
  const addFilterPill = (value: string, label: string) => {
    const btn = el("button", {
      type: "button",
      class: "pill pill-btn",
      "aria-pressed": selectedScopeFilter === value ? "true" : "false",
    }, [label]);
    btn.addEventListener("click", () => {
      selectedScopeFilter = value;
      renderAll();
    });
    pillRow.appendChild(btn);
  };
  addFilterPill("all", `All (${state.totalEntries})`);
  for (const board of state.boards) {
    addFilterPill(board.scopeKey, `${board.label} (${board.entryCount})`);
  }
  wrap.appendChild(pillRow);

  // Search box + Prune Expired button
  const filterInput = el("input", {
    type: "search",
    class: "input",
    placeholder: "Filter entries by key, title, or content...",
    value: memoryQuery,
    "aria-label": "Filter memory entries",
  });
  filterInput.addEventListener("input", () => {
    memoryQuery = filterInput.value;
    renderMemoryEntriesInto(entriesContainer);
  });
  const expiredTotal = state.totalExpiredEntries ?? 0;
  const pruneBtn = el("button", {
    type: "button",
    class: "btn btn-sm btn-danger",
    disabled: expiredTotal === 0,
  }, [`Prune Expired (${expiredTotal})`]);
  pruneBtn.addEventListener("click", () => {
    ui.pruneDialogText.textContent = `Permanently delete ${expiredTotal} expired handoff entry/entries across all boards? Active entries are not affected.`;
    ui.pruneDialog.showModal();
  });
  wrap.appendChild(el("div", { class: "toolbar" }, [filterInput, pruneBtn]));

  const entriesContainer = el("div", { class: "panel-inner" });
  renderMemoryEntriesInto(entriesContainer);
  wrap.appendChild(entriesContainer);

  return wrap;
}

function renderMemoryEntriesInto(container: HTMLElement): void {
  container.replaceChildren();
  if (!state) return;

  const q = memoryQuery.trim().toLowerCase();
  const visibleBoards = state.boards.filter(
    (b) => selectedScopeFilter === "all" || b.scopeKey === selectedScopeFilter,
  );

  let renderedCount = 0;
  for (const board of visibleBoards) {
    const matchingEntries = q
      ? board.entries.filter((e) =>
          `${e.key} ${e.title} ${e.body} ${e.scopeLabel}`.toLowerCase().includes(q),
        )
      : board.entries;

    if (selectedScopeFilter === "all" && q && matchingEntries.length === 0) continue;

    const pct = Math.min(100, Math.round((board.totalBytes / state.inlineBoardCapBytes) * 100));
    const modeBadgeCls =
      board.snapshotMode === "inline"
        ? "badge badge-ok"
        : board.snapshotMode === "index"
          ? "badge badge-warn"
          : "badge badge-muted";
    const modeLabel =
      board.snapshotMode === "inline"
        ? "inline"
        : board.snapshotMode === "index"
          ? "collapsed to index"
          : "empty";

    const card = el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("div", {}, [
          el("h2", { class: "card-title" }, [
            board.label,
            board.scopeKey === state.currentScope ? " (current)" : "",
          ]),
          el("div", { class: "card-meta" }, [board.scopeKey]),
        ]),
        el("span", { class: modeBadgeCls }, [modeLabel]),
      ]),
      el("div", { class: "meter-wrap" }, [
        el("div", { class: "card-meta" }, [
          `${fmtBytes(board.totalBytes)} / ${fmtBytes(state.inlineBoardCapBytes)} inline cap (~${fmtNum(board.estTokens)} tok)`,
        ]),
        el("div", { class: "meter-track" }, [
          el("div", {
            class: `meter-fill${board.totalBytes > state.inlineBoardCapBytes ? " is-over" : pct > 80 ? " is-warn" : ""}`,
            style: `width:${pct}%`,
          }),
        ]),
      ]),
    ]);

    if (matchingEntries.length === 0) {
      card.appendChild(
        el("div", { class: "empty-state" }, [
          q ? `No entries matching "${memoryQuery}".` : "No entries stored on this board yet.",
        ]),
      );
    } else {
      const list = el("div", { class: "entry-list" });
      for (const entry of matchingEntries) {
        renderedCount += 1;
        const editBtn = el("button", { type: "button", class: "btn btn-sm" }, ["Edit"]);
        const delBtn = el("button", { type: "button", class: "btn btn-sm btn-danger" }, ["Delete"]);
        editBtn.addEventListener("click", () => openEntryModal(entry));
        delBtn.addEventListener("click", () => {
          deleteTarget = {
            scopeKey: entry.scopeKey,
            key: entry.key,
            expectedRevision: entry.revision,
          };
          ui.deleteDialogText.textContent = `Remove "${entry.key}" from ${entry.scopeLabel} (rev=${entry.revision})?`;
          ui.deleteDialog.showModal();
        });

        const srcText = entry.source?.conversationId
          ? ` · from ${entry.source.conversationId.slice(0, 8)}${entry.source.step !== undefined ? `#${entry.source.step}` : ""}`
          : "";

        const nowMs = Date.now();
        const isExpired = Boolean(entry.isExpired || (entry.expiresAt !== undefined && entry.expiresAt <= nowMs));
        const daysLeft =
          !isExpired && entry.expiresAt !== undefined
            ? Math.max(0, Math.ceil((entry.expiresAt - nowMs) / 86_400_000))
            : null;
        const isStale = !isExpired && entry.expiresAt === undefined && nowMs - entry.updatedAt > 30 * 24 * 3600 * 1000;
        const ttlBadge = isExpired
          ? el("span", { class: "badge badge-err", title: "Expired — hidden from SessionStart and default board_read" }, ["expired"])
          : daysLeft !== null
            ? el("span", {
                class: `badge ${daysLeft <= 2 ? "badge-warn" : "badge-info"}`,
                title: `Expires ${new Date(entry.expiresAt!).toISOString().slice(0, 10)}`,
              }, [`ttl ${daysLeft}d`])
            : isStale
              ? el("span", { class: "badge badge-warn", title: "Untouched for over 30 days" }, ["stale"])
              : null;
        list.appendChild(
          el("article", { class: "entry-card" }, [
            el("div", { class: "entry-head" }, [
              el("div", { class: "entry-title-group" }, [
                el("div", { class: "entry-key", style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" }, [
                  el("span", {}, [
                    entry.key,
                    entry.title && entry.title !== entry.key ? ` — ${entry.title}` : "",
                  ]),
                  ttlBadge,
                ]),
                el("div", { class: "entry-meta" }, [
                  `rev=${entry.revision} · ${fmtRelative(entry.updatedAt)} · ${fmtBytes(entry.bytes)} (~${fmtNum(entry.estTokens)} tok)${srcText}`,
                ]),
              ]),
              board.editable ? el("div", { class: "entry-actions" }, [editBtn, delBtn]) : null,
            ]),
            el("pre", { class: "entry-body" }, [entry.body]),
          ]),
        );
      }
      card.appendChild(list);
    }

    container.appendChild(card);
  }

  if (renderedCount === 0 && q) {
    container.appendChild(el("div", { class: "empty-state" }, [`No entries found for "${memoryQuery}".`]));
  }
}

function renderTelemetryPanel(): HTMLElement {
  const wrap = el("div", { class: "panel-inner" });
  const banner = renderBannerNode();
  if (banner) wrap.appendChild(banner);

  if (!state) {
    wrap.appendChild(el("div", { class: "empty-state" }, ["Loading telemetry..."]));
    return wrap;
  }

  const t = state.telemetry;
  const clearBtn = el("button", {
    type: "button",
    class: "btn btn-sm btn-danger",
    disabled: t.totalEvents === 0,
  }, ["Clear Log"]);
  clearBtn.addEventListener("click", () => ui.clearDialog.showModal());

  // 7-day token chart
  const maxDayTokens = Math.max(1, ...t.byDay.map((d) => d.estTokens));
  const chart = el("div", { class: "bar-chart", role: "img", "aria-label": "Estimated tokens over the last 7 days" });
  for (const day of t.byDay) {
    const heightPct = day.estTokens > 0 ? Math.max(6, Math.round((day.estTokens / maxDayTokens) * 100)) : 4;
    chart.appendChild(
      el("div", { class: "bar-col", title: `${day.date}: ${day.calls} calls, ~${day.estTokens} tok` }, [
        el("span", { class: "bar-val" }, [day.estTokens > 0 ? fmtNum(day.estTokens) : "0"]),
        el("div", {
          class: `bar-fill${day.estTokens === 0 ? " is-zero" : ""}`,
          style: `height:${heightPct}%`,
        }),
        el("span", { class: "bar-lbl" }, [day.date.slice(5)]),
      ]),
    );
  }

  wrap.appendChild(
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h2", { class: "card-title" }, ["7-Day Estimated Token Usage"]),
        clearBtn,
      ]),
      chart,
    ]),
  );

  // Per-operation summary table
  const byToolTable = el("table", {
    class: "data-table",
    style: '--label-2:"Calls";--label-3:"Avg ms";--label-4:"p95 ms";--label-5:"Est. tok";--label-6:"Errors";',
  });
  byToolTable.appendChild(
    el("thead", {}, [
      el("tr", {}, [
        el("th", {}, ["Operation"]),
        el("th", { class: "num" }, ["Calls"]),
        el("th", { class: "num" }, ["Avg ms"]),
        el("th", { class: "num" }, ["p95 ms"]),
        el("th", { class: "num" }, ["Est. tok"]),
        el("th", { class: "num" }, ["Errors"]),
      ]),
    ]),
  );
  const byToolBody = el("tbody");
  for (const row of t.byTool) {
    byToolBody.appendChild(
      el("tr", {}, [
        el("th", {}, [row.name]),
        el("td", { class: "num" }, [fmtNum(row.count)]),
        el("td", { class: "num" }, [String(row.avgMs)]),
        el("td", { class: "num" }, [String(row.p95Ms)]),
        el("td", { class: "num" }, [`~${fmtNum(row.totalEstTokens)}`]),
        el("td", { class: "num" }, [String(row.errors)]),
      ]),
    );
  }
  byToolTable.appendChild(byToolBody);

  wrap.appendChild(
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h2", { class: "card-title" }, ["Per-Operation Breakdown"]),
        el("span", { class: "card-meta" }, [`${t.hookCount} hooks · ${t.toolCount} tool calls`]),
      ]),
      t.byTool.length === 0
        ? el("div", { class: "empty-state" }, [
            "No telemetry events recorded yet. Hook and tool calls will appear here automatically.",
          ])
        : el("div", { tabindex: "0", role: "region", "aria-label": "Per-operation latency and tokens", class: "table-wrapper" }, [
            byToolTable,
          ]),
    ]),
  );

  // Recent audit events
  const auditTable = el("table", {
    class: "data-table",
    style: '--label-2:"Time";--label-3:"Scope";--label-4:"ms";--label-5:"Est. tok";--label-6:"Status";--label-7:"Detail";',
  });
  auditTable.appendChild(
    el("thead", {}, [
      el("tr", {}, [
        el("th", {}, ["Operation"]),
        el("th", {}, ["Time"]),
        el("th", {}, ["Scope"]),
        el("th", { class: "num" }, ["ms"]),
        el("th", { class: "num" }, ["Est. tok"]),
        el("th", {}, ["Status"]),
        el("th", {}, ["Detail"]),
      ]),
    ]),
  );
  const auditBody = el("tbody");
  for (const ev of t.recentEvents) {
    const statusCls = ev.isError
      ? "badge badge-err"
      : ev.incomplete
        ? "badge badge-warn"
        : "badge badge-ok";
    const statusLbl = ev.isError ? "error" : ev.incomplete ? "incomplete" : "ok";
    const detail = ev.kind === "hook"
      ? `${ev.boardMode || "empty"} (${ev.entryCount ?? 0} entries)`
      : ev.queryPreview || "";
    auditBody.appendChild(
      el("tr", {}, [
        el("th", {}, [ev.name]),
        el("td", { class: "mono" }, [fmtShortTs(ev.ts)]),
        el("td", { class: "truncate", title: ev.scope }, [ev.scope || "—"]),
        el("td", { class: "num" }, [String(ev.durationMs)]),
        el("td", { class: "num" }, [`~${fmtNum(ev.estTokens)}`]),
        el("td", {}, [el("span", { class: statusCls }, [statusLbl])]),
        el("td", { class: "truncate", title: detail }, [detail || "—"]),
      ]),
    );
  }
  auditTable.appendChild(auditBody);

  wrap.appendChild(
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h2", { class: "card-title" }, ["Recent Audit Log"]),
        el("span", { class: "card-meta" }, [`Showing newest ${t.recentEvents.length} event(s)`]),
      ]),
      t.recentEvents.length === 0
        ? el("div", { class: "empty-state" }, ["Audit log is empty."])
        : el("div", { tabindex: "0", role: "region", "aria-label": "Recent audit events", class: "table-wrapper" }, [
            auditTable,
          ]),
    ]),
  );

  return wrap;
}

function renderArchivePanel(): HTMLElement {
  const wrap = el("div", { class: "panel-inner" });
  const banner = renderBannerNode();
  if (banner) wrap.appendChild(banner);

  if (!state) {
    wrap.appendChild(el("div", { class: "empty-state" }, ["Loading session archive..."]));
    return wrap;
  }

  // Live search playground
  const qInput = el("input", {
    type: "search",
    class: "input",
    placeholder: "Test recall across sessions (e.g. keyvault, build error, file.ts)...",
    "aria-label": "Search archive query",
  });
  const modeSelect = el("select", { class: "select", "aria-label": "Search mode" }, [
    el("option", { value: "text" }, ["text"]),
    el("option", { value: "bm25" }, ["bm25 (stemmed)"]),
    el("option", { value: "file_history" }, ["file_history"]),
    el("option", { value: "error_history" }, ["error_history"]),
  ]);
  const scopeSelect = el("select", { class: "select", "aria-label": "Search scope" }, [
    el("option", { value: "all" }, ["All projects"]),
  ]);
  for (const p of state.archive.projects) {
    if (p.scopeKey === "unresolved") continue;
    scopeSelect.appendChild(el("option", { value: p.scopeKey }, [`${p.label} (${p.sessionCount})`]));
  }
  const runBtn = el("button", { type: "submit", class: "btn btn-primary" }, ["Run Search"]);

  const searchResultBox = el("div", { class: "panel-inner" });
  const showSearchResult = (res: SearchPlaygroundResult | null) => {
    searchResultBox.replaceChildren();
    if (!res) return;
    searchResultBox.appendChild(
      el("div", { class: "pill-row" }, [
        el("span", { class: `badge ${res.isError ? "badge-err" : "badge-ok"}` }, [
          res.isError ? "error" : "ok",
        ]),
        el("span", { class: "pill" }, [`${res.durationMs} ms`]),
        el("span", { class: "pill" }, [`${fmtBytes(res.bytes)} (~${fmtNum(res.estTokens)} tok)`]),
      ]),
    );
    searchResultBox.appendChild(el("pre", { class: "search-output" }, [res.text]));
  };
  showSearchResult(lastSearchResult);

  const searchForm = el("form", { class: "toolbar" }, [qInput, modeSelect, scopeSelect, runBtn]);
  searchForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const query = qInput.value.trim();
    if (!query) return;
    runBtn.disabled = true;
    try {
      const chosenScope = scopeSelect.value;
      const res = await app.callServerTool({
        name: "dashboard_search",
        arguments: {
          query,
          mode: modeSelect.value,
          allScopes: chosenScope === "all",
          scopeKey: chosenScope === "all" ? "" : chosenScope,
          maxSessions: 10,
        },
      });
      const sc = res.structuredContent as SearchPlaygroundResult | undefined;
      lastSearchResult = sc || {
        text: "No structured result returned.",
        isError: Boolean(res.isError),
        durationMs: 0,
        bytes: 0,
        estTokens: 0,
      };
      showSearchResult(lastSearchResult);
    } catch (err) {
      lastSearchResult = {
        text: err instanceof Error ? err.message : String(err),
        isError: true,
        durationMs: 0,
        bytes: 0,
        estTokens: 0,
      };
      showSearchResult(lastSearchResult);
    } finally {
      runBtn.disabled = false;
    }
  });

  wrap.appendChild(
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h2", { class: "card-title" }, ["Live Search Playground"]),
        el("span", { class: "card-meta" }, ["Does not pollute telemetry log"]),
      ]),
      searchForm,
      searchResultBox,
    ]),
  );

  // Per-project archive table
  const projTable = el("table", {
    class: "data-table",
    style: '--label-2:"Sessions";--label-3:"Last Active";--label-4:"Scope Key";--label-5:"Action";',
  });
  projTable.appendChild(
    el("thead", {}, [
      el("tr", {}, [
        el("th", {}, ["Project"]),
        el("th", { class: "num" }, ["Sessions"]),
        el("th", {}, ["Last Active"]),
        el("th", {}, ["Scope Key"]),
        el("th", {}, ["Action"]),
      ]),
    ]),
  );
  const projBody = el("tbody");
  for (const p of state.archive.projects) {
    const inspectBtn = el("button", { type: "button", class: "btn btn-sm" }, ["Inspect"]);
    inspectBtn.addEventListener("click", () => openInspectorModal(p));

    const actions: Array<Node | string> = [inspectBtn];
    if (p.scopeKey !== "unresolved") {
      const renameBtn = el("button", { type: "button", class: "btn btn-sm" }, ["Rename"]);
      renameBtn.addEventListener("click", () => {
        renameTarget = p;
        ui.renameFormError.hidden = true;
        const folderInfo = p.workspaces && p.workspaces.length > 0 ? ` · folders: ${p.workspaces.join(", ")}` : "";
        ui.renameDialogMeta.textContent = `${p.scopeKey}${folderInfo}`;
        ui.renameLabelInput.value = p.label;
        ui.renameResetBtn.disabled = !p.hasCustomLabel;
        ui.renameDialog.showModal();
      });
      actions.push(renameBtn);
    }

    const headerChildren: Array<Node | string> = [
      el("div", { style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" }, [
        el("span", {}, [p.label]),
        p.hasCustomLabel ? el("span", { class: "badge badge-info" }, ["custom"]) : null,
      ]),
    ];
    if (p.workspaces && p.workspaces.length > 1) {
      headerChildren.push(
        el("div", {
          style: "font-weight:400;font-family:var(--font);font-size:10px;color:var(--fg-tertiary);white-space:normal;",
        }, [p.workspaces.join(", ")]),
      );
    }

    projBody.appendChild(
      el("tr", {}, [
        el("th", {}, headerChildren),
        el("td", { class: "num" }, [fmtNum(p.sessionCount)]),
        el("td", {}, [fmtRelative(p.latestUpdatedMs)]),
        el("td", { class: "mono truncate", title: p.scopeKey }, [p.scopeKey]),
        el("td", {}, [el("div", { class: "entry-actions" }, actions)]),
      ]),
    );
  }
  projTable.appendChild(projBody);

  wrap.appendChild(
    el("div", { class: "card" }, [
      el("div", { class: "card-header" }, [
        el("h2", { class: "card-title" }, ["Archive Coverage by Project"]),
        el("span", { class: "card-meta" }, [
          `${state.archive.totalSessions} total · ${state.archive.coverageLabel || "none"}`,
        ]),
      ]),
      state.archive.projects.length === 0
        ? el("div", { class: "empty-state" }, ["No indexed sessions found."])
        : el("div", { tabindex: "0", role: "region", "aria-label": "Projects in session archive", class: "table-wrapper" }, [
            projTable,
          ]),
    ]),
  );

  return wrap;
}

function renderPlaybooksPanel(): HTMLElement {
  const wrap = el("div", { class: "panel-inner" });
  const banner = renderBannerNode();
  if (banner) wrap.appendChild(banner);

  if (!state) {
    wrap.appendChild(el("div", { class: "empty-state" }, ["Loading playbooks..."]));
    return wrap;
  }

  const pb = state.playbooks ?? { saved: [], candidates: [], totalCandidates: 0, dismissedCount: 0 };
  const totalCand = pb.totalCandidates ?? pb.candidates.length;
  const badgeText =
    totalCand > pb.candidates.length
      ? `Showing ${pb.candidates.length} of ${totalCand} candidates`
      : `${totalCand} candidate(s)`;

  // Suggested Playbooks (mined from Failure -> Edits -> Passing Rerun)
  const dismissAllBtn = el("button", {
    type: "button",
    class: "btn btn-sm",
    disabled: totalCand === 0,
  }, [totalCand > 0 ? `Dismiss All (${totalCand})` : "Dismiss All"]);
  dismissAllBtn.addEventListener("click", async () => {
    if (totalCand === 0) return;
    dismissAllBtn.disabled = true;
    try {
      const res = await app.callServerTool({
        name: "dashboard_dismiss_playbook",
        arguments: { dismissAll: true },
      });
      const sc = res.structuredContent as { ok?: boolean; message?: string; state?: DashboardStateView } | undefined;
      if (sc?.state) state = sc.state;
      setBanner(res.isError || sc?.ok === false ? "err" : "ok", sc?.message || `Dismissed all ${totalCand} candidate(s).`);
      renderAll();
    } catch (err) {
      setBanner("err", err instanceof Error ? err.message : String(err));
      dismissAllBtn.disabled = false;
      renderAll();
    }
  });

  const candCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [
        el("h2", { class: "card-title" }, ["Suggested Playbooks (from past sessions)"]),
        el("div", { class: "card-meta" }, [
          `Verified failure → edits → exit-0 rerun patterns${pb.dismissedCount > 0 ? ` · ${pb.dismissedCount} dismissed` : ""}`,
        ]),
      ]),
      el("div", { class: "header-actions" }, [
        el("span", { class: "badge badge-info" }, [badgeText]),
        dismissAllBtn,
      ]),
    ]),
  ]);

  if (pb.candidates.length === 0) {
    candCard.appendChild(
      el("div", { class: "empty-state" }, [
        "No new verified fix candidates found yet. As sessions hit errors and later pass with the same command, suggestions will appear here automatically.",
      ]),
    );
  } else {
    const list = el("div", { class: "entry-list" });
    for (const c of pb.candidates) {
      const saveBtn = el("button", { type: "button", class: "btn btn-sm btn-primary" }, ["Save as Playbook"]);
      saveBtn.addEventListener("click", () => {
        openEntryModal(null, {
          scopeKey: c.scopeKey,
          key: c.suggestedKey,
          title: c.suggestedTitle,
          body: c.suggestedBody,
        });
      });

      const dismissBtn = el("button", { type: "button", class: "btn btn-sm" }, ["Dismiss"]);
      dismissBtn.addEventListener("click", async () => {
        dismissBtn.disabled = true;
        try {
          const res = await app.callServerTool({
            name: "dashboard_dismiss_playbook",
            arguments: { candidateId: c.id },
          });
          const sc = res.structuredContent as { ok?: boolean; message?: string; state?: DashboardStateView } | undefined;
          if (sc?.state) state = sc.state;
          setBanner(res.isError || sc?.ok === false ? "err" : "ok", sc?.message || "Candidate dismissed.");
          renderAll();
        } catch (err) {
          setBanner("err", err instanceof Error ? err.message : String(err));
          dismissBtn.disabled = false;
          renderAll();
        }
      });

      const filesText = c.editedFiles.length > 0 ? c.editedFiles.join(", ") : "(command/config adjustment)";
      list.appendChild(
        el("article", { class: "entry-card" }, [
          el("div", { class: "entry-head" }, [
            el("div", { class: "entry-title-group" }, [
              el("div", { class: "entry-key", style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" }, [
                el("span", {}, [c.suggestedTitle]),
                el("span", { class: "badge badge-ok" }, [`seen ${c.occurrences}×`]),
                el("span", { class: "badge badge-muted" }, [c.scopeLabel]),
              ]),
              el("div", { class: "entry-meta" }, [
                `session ${c.shortId} #${c.stepIndex} · ${fmtRelative(c.updatedMs)} · edited: ${filesText}`,
              ]),
            ]),
            el("div", { class: "entry-actions" }, [saveBtn, dismissBtn]),
          ]),
          el("pre", { class: "entry-body" }, [
            `Command: ${c.invocation}\nError:   ${c.errorSnippet}`,
          ]),
        ]),
      );
    }
    candCard.appendChild(list);
  }
  wrap.appendChild(candCard);

  // Saved Playbooks
  const newPlaybookBtn = el("button", { type: "button", class: "btn btn-sm btn-primary" }, ["+ New Playbook"]);
  newPlaybookBtn.addEventListener("click", () => {
    openEntryModal(null, {
      scopeKey: state?.currentScope || "global",
      key: "playbook-",
      title: "",
      body: "**Trigger:** \n\n**Verified fix:**\n- \n",
    });
  });

  const savedCard = el("div", { class: "card" }, [
    el("div", { class: "card-header" }, [
      el("div", {}, [
        el("h2", { class: "card-title" }, ["Saved Playbooks"]),
        el("div", { class: "card-meta" }, ["Reusable procedures stored on the Project Blackboard (playbook-* keys)"]),
      ]),
      newPlaybookBtn,
    ]),
  ]);

  if (pb.saved.length === 0) {
    savedCard.appendChild(
      el("div", { class: "empty-state" }, [
        "No playbooks saved yet. Click 'Save as Playbook' on a candidate above or '+ New Playbook' to create one.",
      ]),
    );
  } else {
    const list = el("div", { class: "entry-list" });
    for (const entry of pb.saved) {
      const editBtn = el("button", { type: "button", class: "btn btn-sm" }, ["Edit"]);
      const delBtn = el("button", { type: "button", class: "btn btn-sm btn-danger" }, ["Delete"]);
      editBtn.addEventListener("click", () => openEntryModal(entry));
      delBtn.addEventListener("click", () => {
        deleteTarget = {
          scopeKey: entry.scopeKey,
          key: entry.key,
          expectedRevision: entry.revision,
        };
        ui.deleteDialogText.textContent = `Remove playbook "${entry.key}" from ${entry.scopeLabel} (rev=${entry.revision})?`;
        ui.deleteDialog.showModal();
      });

      list.appendChild(
        el("article", { class: "entry-card" }, [
          el("div", { class: "entry-head" }, [
            el("div", { class: "entry-title-group" }, [
              el("div", { class: "entry-key", style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" }, [
                el("span", {}, [entry.title && entry.title !== entry.key ? `${entry.key} — ${entry.title}` : entry.key]),
                el("span", { class: "badge badge-muted" }, [entry.scopeLabel]),
              ]),
              el("div", { class: "entry-meta" }, [
                `rev=${entry.revision} · ${fmtRelative(entry.updatedAt)} · ${fmtBytes(entry.bytes)} (~${fmtNum(entry.estTokens)} tok)`,
              ]),
            ]),
            el("div", { class: "entry-actions" }, [editBtn, delBtn]),
          ]),
          el("pre", { class: "entry-body" }, [entry.body]),
        ]),
      );
    }
    savedCard.appendChild(list);
  }
  wrap.appendChild(savedCard);

  return wrap;
}

function renderAll(): void {
  ui.refreshBtn.disabled = isBusy;
  if (state) {
    const scopeHint = state.currentScope ? ` · scope: ${state.currentScope}` : "";
    ui.subtitle.textContent = `${state.totalEntries} shared entries · ${state.archive.totalSessions} sessions (${state.archive.coverageLabel || "none"})${scopeHint}`;
    const candCount = state.playbooks?.totalCandidates ?? state.playbooks?.candidates.length ?? 0;
    const pbBtn = ui.tabButtons.get("playbooks");
    if (pbBtn) pbBtn.textContent = candCount > 0 ? `Playbooks (${candCount})` : "Playbooks";
  }
  ui.tabPanels.get("overview")!.replaceChildren(renderOverviewPanel());
  ui.tabPanels.get("memory")!.replaceChildren(renderMemoryPanel());
  ui.tabPanels.get("playbooks")!.replaceChildren(renderPlaybooksPanel());
  ui.tabPanels.get("telemetry")!.replaceChildren(renderTelemetryPanel());
  ui.tabPanels.get("archive")!.replaceChildren(renderArchivePanel());
}

function isUserEditingInPanel(): boolean {
  const active = document.activeElement;
  if (!active || !(active instanceof HTMLElement)) return false;
  const tag = active.tagName;
  if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT") return false;
  return Boolean(active.closest('section[role="tabpanel"]'));
}

function hasOpenDialog(): boolean {
  return (
    ui.entryDialog.open ||
    ui.deleteDialog.open ||
    ui.clearDialog.open ||
    ui.pruneDialog.open ||
    ui.renameDialog.open ||
    ui.inspectorDialog.open
  );
}

function syncLiveTimer(): void {
  if (liveTimerId !== null) {
    window.clearInterval(liveTimerId);
    liveTimerId = null;
  }
  ui.liveDot.classList.toggle("is-active", liveIntervalMs > 0);
  if (liveIntervalMs > 0) {
    liveTimerId = window.setInterval(() => {
      if (document.hidden || isBusy || isSilentRefreshing || hasOpenDialog() || isUserEditingInPanel()) {
        return;
      }
      void refreshState({ silent: true });
    }, liveIntervalMs);
  }
}

async function refreshState(opts: { silent?: boolean } = {}): Promise<void> {
  const silent = Boolean(opts.silent);
  if (silent) {
    if (isSilentRefreshing || isBusy) return;
    isSilentRefreshing = true;
  } else {
    isBusy = true;
    renderAll();
  }
  try {
    const res = await app.callServerTool({
      name: "dashboard_get_state",
      arguments: currentConversationId ? { conversationId: currentConversationId } : {},
    });
    const sc = res.structuredContent as DashboardStateView | undefined;
    if (sc) {
      state = sc;
      if (!silent) statusBanner = null;
    } else if (!silent && res.isError) {
      setBanner("err", "Failed to refresh dashboard state.");
    }
  } catch (err) {
    if (!silent) {
      setBanner("err", err instanceof Error ? err.message : String(err));
    }
  } finally {
    if (silent) {
      isSilentRefreshing = false;
      if (!hasOpenDialog() && !isUserEditingInPanel()) {
        renderAll();
      }
    } else {
      isBusy = false;
      renderAll();
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden && liveIntervalMs > 0 && !isBusy && !hasOpenDialog() && !isUserEditingInPanel()) {
    void refreshState({ silent: true });
  }
});

function applyHostContext(ctx: McpUiHostContext | undefined): void {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
}

// Register handlers BEFORE connect() so initial tool input/result are never missed.
app.ontoolinput = ({ arguments: args }) => {
  const cid = (args as Record<string, unknown> | undefined)?.conversationId;
  if (typeof cid === "string" && cid.trim()) {
    currentConversationId = cid.trim();
  }
};

app.ontoolresult = (result) => {
  const sc = result.structuredContent as DashboardStateView | undefined;
  if (sc && Array.isArray(sc.boards)) {
    state = sc;
    statusBanner = null;
    renderAll();
  }
};

app.onhostcontextchanged = (ctx) => {
  applyHostContext(ctx);
};

async function init(): Promise<void> {
  renderAll();
  await app.connect();
  applyHostContext(app.getHostContext());
  if (!state) {
    await refreshState();
  }
  syncLiveTimer();
}

init().catch((err) => {
  setBanner("err", `Failed to connect to Antigravity host: ${err instanceof Error ? err.message : String(err)}`);
  renderAll();
});
