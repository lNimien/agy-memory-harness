import type { Lang } from "./i18n";

export function esc(val: unknown): string {
  return String(val ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function fmtDur(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "-";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m${s}s`;
}

export function fmtTok(n: number | null | undefined): string {
  const v = Number(n || 0);
  if (v >= 1_000_000) return `${(v / 1_000_000).toFixed(2)}M`;
  if (v >= 10_000) return `${(v / 1_000).toFixed(1)}k`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(2)}k`;
  return String(Math.round(v));
}

export function fmtBytes(bytes: number | null | undefined): string {
  const b = Number(bytes || 0);
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(2)} MB`;
  if (b >= 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${Math.round(b)} B`;
}

export function shortTime(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso).slice(11, 19);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  } catch {
    return String(iso).slice(11, 19);
  }
}

export function toFileUri(absPath: string): string {
  const norm = absPath.replace(/\\/g, "/");
  return norm.startsWith("/") ? `file://${norm}` : `file:///${norm}`;
}

export function timingBadgeText(source: string | null | undefined, lang: Lang): string {
  if (source === "hook_ms") return lang === "en" ? "Hook exact" : "Hook 精确";
  if (source === "native_ts") return lang === "en" ? "Native timestamp" : "原生时间戳";
  if (source === "log_delta") return lang === "en" ? "Log estimate" : "日志估算";
  return "";
}

export interface UIMemoryEntry {
  id: string;
  date: string | null;
  gitBranches: string[];
  projectLabel?: string | null;
  branches: string[] | null;
  summary: string | null;
  body: string;
  raw: string;
}

export interface UISuggestion {
  id: string;
  kind: "memory" | "todo";
  target: string;
  content: string;
  summary?: string;
  branches?: string[] | null;
  quadrant?: string | null;
  due?: string | null;
  cat?: string | null;
  projectId?: string | null;
  projectName?: string | null;
  workspacePath?: string | null;
  reason?: string;
  count: number;
  updatedAt: string;
}

export interface UISkill {
  name: string;
  description: string;
  scope: "project" | "global" | "plugin" | "builtin" | "pending";
  enabled: boolean;
  editable: boolean;
  migratable: boolean;
  pluginName?: string;
  dirPath: string;
  skillFile: string;
  targetScope?: "project" | "global";
  projectPath?: string;
  reason?: string;
}

export interface UITodo {
  id: string;
  track: string;
  time: string;
  quadrant: string | null;
  due: string | null;
  status: string;
  cat: string | null;
  doneAt: string | null;
  originalTrack?: string | null;
  text: string;
  filePath?: string;
}

export interface NativeRuleItem {
  id: string;
  name: string;
  scope: "project" | "global" | "plugin";
  kind: "directory_doc" | "rules_dir" | "plugin_rule";
  filePath: string;
  relPath: string;
  editable: boolean;
  deletable: boolean;
  sizeBytes: number;
  estimatedTokens: number;
  overFileCap: boolean;
  pluginName?: string;
  content: string;
  preview: string;
}

export interface NativeRulesInspection {
  workspacePath: string | null;
  projectRules: NativeRuleItem[];
  globalRules: NativeRuleItem[];
  pluginRules: NativeRuleItem[];
  totalBytes: number;
  totalEstimatedTokens: number;
  budgetLimitTokens: number;
  budgetPct: number;
  overBudget: boolean;
}

export interface TranslationEntry {
  text: string;
  showOriginal: boolean;
  loading?: boolean;
  error?: string;
}

export type SelectedTraceItem =
  | { kind: "init" }
  | { kind: "turn"; turnIndex: number }
  | { kind: "ctx"; turnIndex: number; stepIndex: number }
  | { kind: "model"; turnIndex: number; stepIndex: number }
  | { kind: "tool"; turnIndex: number; stepIndex: number; toolIdx: number };

export interface UIState {
  activeTab: "trace" | "skills" | "memory" | "todos" | "settings";
  uiLang: Lang;
  uiTheme: "auto" | "light" | "dark";
  autoFollow: boolean;
  pinnedConvId: string | null;
  pinnedProjectId: string | null;
  sessionMenuOpen: boolean;
  lastStateDigest: string;
  traceSearch: string;
  expandedTurns: Record<number, boolean>;
  selectedTraceItem: SelectedTraceItem | null;
  inspectorSubTab: "detail" | "rules" | "tools";
  convStack: string[];
  skillSubTab: "dual" | "ecosystem" | "pending";
  skillSearch: string;
  selectedSkillDir: string | null;
  selectedSkillName: string;
  selectedSkillScope: string;
  selectedSkillFiles: string[];
  selectedSkillFileRel: string;
  selectedSkillFileContent: string;
  createSkillModal: {
    name: string;
    scope: "project" | "global";
    description: string;
    template: "blank" | "workflow" | "checklist";
    body: string;
  } | null;
  memorySubTab:
    | "suggestions"
    | "project_log"
    | "key"
    | "rules"
    | "global"
    | "daily_archive"
    | "sync";
  memoryViewMode: "pretty" | "raw";
  memorySearch: string;
  memoryPage: number;
  selectedDailyDate: string;
  selectedKeyBranches: string[];
  sugScopeFilter: "relevant" | "project" | "global" | "other";
  ruleEditorModal: {
    targetPath?: string;
    scope: "project" | "global";
    fileName: string;
    content: string;
    isNew: boolean;
  } | null;
  todoView: "quadrant" | "list";
  todoTrack: "project" | "work" | "life" | "daily" | "archive";
  settingsSubTab: "guide" | "config" | "backup";
  fullStepModal: { title: string; body: string; cacheKey?: string } | null;
  editEntryModal: {
    track: string;
    entryId: string;
    content: string;
    summary: string;
    branches: string;
  } | null;
  translations: Record<string, TranslationEntry>;
  lastBackupReport: string;
  lastSyncMessage: string;
  canSendMessage: boolean;
  bootstrap: Record<string, any> | null;
}

const translationSources = new Map<string, string>();

export function setTranslationSource(key: string, text: string): void {
  translationSources.set(key, text);
}

export function getTranslationSource(key: string): string {
  return translationSources.get(key) || "";
}

export function renderTranslationBlock(
  state: UIState,
  key: string,
  compact = false,
): string {
  const tr = state.translations[key];
  if (!tr) return "";
  if (tr.loading) {
    return `<div class="trans-box ${compact ? "compact" : ""}"><span class="muted">${state.uiLang === "en" ? "Translating..." : "正在翻译为中文..."}</span></div>`;
  }
  if (tr.error) {
    return `<div class="trans-box error ${compact ? "compact" : ""}"><span>${esc(tr.error)}</span></div>`;
  }
  if (tr.showOriginal) return "";
  return `
    <div class="trans-box ${compact ? "compact" : ""}">
      <div class="trans-head">
        <span class="pill accent">Translation</span>
        <button class="btn xs ghost" data-act="toggle-trans-orig" data-tkey="${esc(key)}">Hide</button>
      </div>
      <div class="trans-body">${esc(tr.text)}</div>
    </div>
  `;
}
