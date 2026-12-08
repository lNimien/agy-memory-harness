import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import {
  canonicalizePath,
  getBrainRoot,
  readJsonSafeSync,
  withLockSync,
  atomicWriteJsonSync,
} from "../core/fs-lock";
import {
  extractTitleFromFirstPrompt,
  extractUserRequestText,
  extractWorkspaceFromText,
  isTopLevelTranscript,
  resolveFocusedConversation,
  type ConversationSummary,
} from "../core/session-follower";
import { listRecordedSessions } from "../core/memory-store";
import type { ActiveSessionInfo, BookmarkItem } from "../core/types";

export type { ConversationSummary };
export { extractUserRequestText, extractTitleFromFirstPrompt };

export type TimingSource = "hook_ms" | "native_ts" | "log_delta";

export interface SwimlaneItem {
  id: string;
  lane: "input" | "model" | "tool";
  stepIndex: number;
  turnIndex: number;
  label: string;
  status: string;
  offsetMs: number;
  durationMs: number;
  timingSource: TimingSource;
  tokens?: number;
}

export interface ToolCallItem {
  stepIndex: number;
  toolName: string;
  friendlySummary: string;
  argsPreview: string;
  outputPreview: string;
  status: string;
  durationMs: number | null;
  timingSource: TimingSource | null;
  truncated: boolean;
  subagentConvId?: string | null;
}

export interface PlannerStepItem {
  stepIndex: number;
  model: string;
  thinking: string;
  content: string;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitRate: number;
  durationMs: number | null;
  tokPerSec: number | null;
  timingSource: TimingSource | null;
  truncated: boolean;
  tools: ToolCallItem[];
}

export interface InitialContextSnapshot {
  systemMessages: Array<{
    stepIndex: number;
    label: string;
    category: "memory" | "plan_review" | "mode_switch" | "task_notify" | "system";
    preview: string;
    fullText: string;
    truncated: boolean;
  }>;
  contextSummary: string;
  additionalMetadata: string;
  userSettingsNotices: string[];
  distinctTools: string[];
  firstModel: string;
  workspacePath?: string;
}

export type TurnEvent =
  | {
      kind: "context";
      stepIndex: number;
      label: string;
      category: "memory" | "plan_review" | "mode_switch" | "task_notify" | "system";
      preview: string;
      truncated: boolean;
    }
  | {
      kind: "model";
      stepIndex: number;
      step: PlannerStepItem;
      phaseLabel: string;
    }
  | {
      kind: "tool";
      stepIndex: number;
      tool: ToolCallItem;
      friendlySummary: string;
    };

export interface TrajectoryTurn {
  turnIndex: number;
  createdAt: string;
  userText: string;
  mediaCount: number;
  contexts: Array<{ stepIndex: number; preview: string; truncated: boolean }>;
  plannerSteps: PlannerStepItem[];
  events: TurnEvent[];
  totalTokens: number;
  totalDurationMs: number;
}

export interface ParsedTrajectory {
  conversationId: string;
  title: string;
  workspacePath?: string;
  totalDurationMs: number;
  timelineSpanMs: number;
  turnCount: number;
  modelCallCount: number;
  toolCallCount: number;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  avgCacheHitRate: number;
  initialContextSnapshot: InitialContextSnapshot;
  swimlanes: SwimlaneItem[];
  turns: TrajectoryTurn[];
  bookmarks: BookmarkItem[];
}

export interface HookTimingRecord {
  kind: "model" | "tool";
  conversationId: string;
  stepIndex?: number;
  toolName?: string;
  durationMs: number;
  timestampMs: number;
  error?: string;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function appendHookTiming(dataDir: string, rec: HookTimingRecord): void {
  const safeCid = rec.conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const file = path.join(dataDir, "timings", `${safeCid}.jsonl`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(rec) + "\n", "utf8");
}

function loadHookTimings(
  dataDir: string,
  conversationId: string,
): { byStep: Map<number, HookTimingRecord>; sequentialTools: HookTimingRecord[] } {
  const safeCid = conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const file = path.join(dataDir, "timings", `${safeCid}.jsonl`);
  const byStep = new Map<number, HookTimingRecord>();
  const sequentialTools: HookTimingRecord[] = [];
  if (!fs.existsSync(file)) return { byStep, sequentialTools };

  const lines = fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    try {
      const rec = JSON.parse(line) as HookTimingRecord;
      if (typeof rec.stepIndex === "number" && rec.stepIndex >= 0) {
        byStep.set(rec.stepIndex, rec);
      } else if (rec.kind === "tool") {
        sequentialTools.push(rec);
      }
    } catch {
      // Ignore malformed timing line
    }
  }
  return { byStep, sequentialTools };
}

function resolveTranscriptFile(conversationId: string, full = false): string {
  const logsDir = path.join(getBrainRoot(), conversationId, ".system_generated", "logs");
  const target = path.join(logsDir, full ? "transcript_full.jsonl" : "transcript.jsonl");
  if (fs.existsSync(target)) return target;
  return path.join(logsDir, "transcript.jsonl");
}

export function listConversationsForUI(
  dataDir: string,
  filterWorkspacePath?: string | null,
  limit = 35,
): ConversationSummary[] {
  const brainRoot = getBrainRoot();
  if (!fs.existsSync(brainRoot)) return [];

  const recordedMap = new Map(
    listRecordedSessions(dataDir).map((s) => [s.conversationId, s]),
  );

  const entries: Array<{ id: string; tp: string; mtimeMs: number }> = [];
  for (const ent of fs.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const tp = path.join(brainRoot, ent.name, ".system_generated", "logs", "transcript.jsonl");
    if (!fs.existsSync(tp)) continue;
    try {
      const st = fs.statSync(tp);
      entries.push({ id: ent.name, tp, mtimeMs: st.mtimeMs });
    } catch {
      // Ignore
    }
  }

  entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const filterCanon = filterWorkspacePath ? canonicalizePath(filterWorkspacePath) : null;
  const result: ConversationSummary[] = [];

  for (const item of entries.slice(0, 120)) {
    const head = isTopLevelTranscript(item.tp);
    const sess = recordedMap.get(item.id);
    if (!head.topLevel && !sess) continue;

    const wsHint = sess?.workspacePath || head.workspaceHint || "";
    if (filterCanon && wsHint) {
      try {
        if (canonicalizePath(wsHint) !== filterCanon) continue;
      } catch {
        // Ignore invalid path
      }
    }

    const title =
      sess?.title ||
      (head.firstUserContent ? extractTitleFromFirstPrompt(head.firstUserContent, item.id) : item.id.slice(0, 8));

    result.push({
      conversationId: item.id,
      title,
      workspacePath: wsHint || undefined,
      projectName: sess?.projectName || (wsHint ? path.basename(wsHint) : undefined),
      updatedAtMs: item.mtimeMs,
      updatedAtIso: new Date(item.mtimeMs).toISOString(),
      model: head.firstModel || undefined,
      isSubagent: false,
    });
    if (result.length >= limit) break;
  }

  return result;
}

/**
 * Resolves the owning session (or pinned target) via multi-signal session follower.
 */
export async function resolveCurrentSessionOnly(
  dataDir: string,
  opts?: {
    requestedConvId?: string | null;
    activeWorkspacePath?: string | null;
    followActive?: boolean;
  },
): Promise<{
  activeConvId: string;
  currentSessionConvId: string;
  currentTitle: string;
  isRunning: boolean;
  workspacePath: string | null;
}> {
  const res = await resolveFocusedConversation(dataDir, {
    pinnedConvId: opts?.requestedConvId || null,
    followActive: opts?.requestedConvId ? false : opts?.followActive !== false,
    preferredWorkspacePath: opts?.activeWorkspacePath || null,
    enableWindowWatcher: false,
  });
  return {
    activeConvId: res.activeConvId,
    currentSessionConvId: res.currentSessionConvId,
    currentTitle: res.activeConvTitle,
    isRunning: res.isRunning,
    workspacePath: res.workspacePath,
  };
}

interface RawTranscriptRow {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  thinking?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: Array<{ name?: string; args?: Record<string, unknown> }>;
  truncated_fields?: string[];
  media?: unknown[];
}

function unquoteJsonStr(val: unknown): string {
  if (typeof val !== "string") return "";
  let s = val.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === "string") s = parsed;
    } catch {
      // Keep raw
    }
  }
  return s;
}

export function summarizeToolCall(
  toolName: string,
  args: Record<string, unknown> | undefined,
): string {
  const a = args || {};
  const base = (p: unknown) => {
    const s = unquoteJsonStr(p);
    return s ? path.basename(s.replace(/\\/g, "/")) : "";
  };

  if (toolName === "read_file" || toolName === "view_file") {
    const f = base(a.Path || a.AbsolutePath);
    const s = a.StartLine ?? "";
    const e = a.EndLine ?? "";
    const range = s || e ? ` (L${s || 1}-${e || "?"})` : "";
    return `Read file ${f}${range}`;
  }
  if (toolName === "edit_file" || toolName === "replace_file_content" || toolName === "multi_replace_file_content") {
    return `Edit file ${base(a.Path || a.TargetFile)}`;
  }
  if (toolName === "write_file" || toolName === "write_to_file") {
    return `Write file ${base(a.Path || a.TargetFile)}`;
  }
  if (toolName === "run_command") {
    const cmd = unquoteJsonStr(a.CommandLine || a.command).slice(0, 64);
    const sum = unquoteJsonStr(a.toolSummary);
    return sum ? `${sum} · ${cmd}` : `Run command: ${cmd}`;
  }
  if (toolName.includes("batch_search")) {
    const qCount = Array.isArray(a.queries) ? a.queries.length : 1;
    return `Parallel search (${qCount}): ${unquoteJsonStr(a.toolSummary) || "code/files"}`;
  }
  if (toolName.includes("apply_edits")) {
    const eCount = Array.isArray(a.edits) ? a.edits.length : 1;
    return `Batch edit (${eCount} files): ${unquoteJsonStr(a.toolSummary) || ""}`.trim();
  }
  if (toolName.includes("read_slices") || toolName.includes("quick_outline")) {
    return `Read outline/slices: ${unquoteJsonStr(a.toolSummary) || ""}`.trim();
  }
  if (toolName === "invoke_subagent") {
    return `Invoke subagent [${unquoteJsonStr(a.Role) || unquoteJsonStr(a.TypeName) || "worker"}]`;
  }
  if (toolName === "send_message") {
    return `Message agent (${unquoteJsonStr(a.Recipient).slice(0, 8)})`;
  }
  if (toolName === "search_web") {
    return `Web search: ${unquoteJsonStr(a.query).slice(0, 60)}`;
  }
  if (toolName === "memory") {
    return `Memory [${unquoteJsonStr(a.action)}${a.target ? ` -> ${unquoteJsonStr(a.target)}` : ""}]`;
  }
  if (toolName === "skill_manage") {
    return `Skill manage [${unquoteJsonStr(a.action)} ${unquoteJsonStr(a.name)}]`.trim();
  }
  if (toolName === "dtodo") {
    return `Todos [${unquoteJsonStr(a.action)}]`;
  }
  if (toolName === "enter_plan_mode" || toolName === "exit_plan_mode") {
    return toolName === "enter_plan_mode" ? "Return to plan review" : "Submit approved plan";
  }
  if (toolName === "update_steps" || toolName === "update_focus") {
    return toolName === "update_focus"
      ? `Update focus: ${unquoteJsonStr(a.focus).slice(0, 50)}`
      : "Update step checklist";
  }
  return `Call ${toolName}`;
}

function classifyContextMessage(content: string): {
  label: string;
  category: "memory" | "plan_review" | "mode_switch" | "task_notify" | "system";
} {
  if (content.includes("[Memory Harness Context]")) {
    return { label: "Session memory snapshot", category: "memory" };
  }
  if (content.includes("[Memory Harness Delta]")) {
    return { label: "Incremental memory / pattern injection", category: "memory" };
  }
  if (content.includes("[plan review") || content.includes("enter_plan_mode")) {
    return { label: "Plan review", category: "plan_review" };
  }
  if (content.includes("Plan mode is off") || content.includes("<plan>")) {
    return { label: "Switch to execution mode (approved plan)", category: "mode_switch" };
  }
  if (content.includes("<CONTEXT_SUMMARY>")) {
    return { label: "Compacted conversation summary", category: "system" };
  }
  if (
    content.includes("background task") ||
    content.includes("subagent") ||
    content.includes("A message arrives")
  ) {
    return { label: "Background task / subagent message", category: "task_notify" };
  }
  return { label: "System context", category: "system" };
}

function formatArgsPreview(args: Record<string, unknown> | undefined): string {
  if (!args || typeof args !== "object") return "{}";
  const compact: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string") {
      let clean = v;
      if (clean.startsWith('"') && clean.endsWith('"')) {
        try {
          clean = JSON.parse(clean) as string;
        } catch {
          // Keep as is
        }
      }
      compact[k] = clean.length > 90 ? clean.slice(0, 89) + "…" : clean;
    } else {
      const s = JSON.stringify(v);
      compact[k] = s && s.length > 90 ? s.slice(0, 89) + "…" : v;
    }
  }
  const str = JSON.stringify(compact);
  return str.length > 220 ? str.slice(0, 219) + "…" : str;
}

function detectSubagentConvId(toolName: string, output: string): string | null {
  if (toolName !== "invoke_subagent" && toolName !== "send_message") return null;
  const brainRoot = getBrainRoot();
  const matches = output.match(UUID_RE) || [];
  for (const cand of matches) {
    if (fs.existsSync(path.join(brainRoot, cand))) {
      return cand;
    }
  }
  return null;
}

function extractNativeToolDurationMs(rawOut: string): number | null {
  if (!rawOut) return null;
  const createdMatches = Array.from(rawOut.matchAll(/^Created At:\s*([^\r\n]+)$/gm));
  const completedMatches = Array.from(rawOut.matchAll(/^Completed At:\s*([^\r\n]+)$/gm));
  if (createdMatches.length === 0 || completedMatches.length === 0) return null;
  const startMs = Date.parse(createdMatches[0]![1]!.trim());
  const endMs = Date.parse(completedMatches[completedMatches.length - 1]![1]!.trim());
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return Math.max(25, Math.min(300_000, endMs - startMs));
}

export function parseTrajectoryFromFile(
  conversationId: string,
  transcriptPath: string,
  dataDir: string,
): ParsedTrajectory {
  const bookmarks = listBookmarks(dataDir, conversationId);
  const emptyInit: InitialContextSnapshot = {
    systemMessages: [],
    contextSummary: "",
    additionalMetadata: "",
    userSettingsNotices: [],
    distinctTools: [],
    firstModel: "",
  };
  if (!fs.existsSync(transcriptPath)) {
    return {
      conversationId,
      title: conversationId.slice(0, 8),
      totalDurationMs: 0,
      timelineSpanMs: 0,
      turnCount: 0,
      modelCallCount: 0,
      toolCallCount: 0,
      totalInputTokens: 0,
      totalCacheReadTokens: 0,
      totalOutputTokens: 0,
      avgCacheHitRate: 0,
      initialContextSnapshot: emptyInit,
      swimlanes: [],
      turns: [],
      bookmarks,
    };
  }

  const lines = fs.readFileSync(transcriptPath, "utf8").split(/\r?\n/).filter(Boolean);
  const rawRows: RawTranscriptRow[] = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line) as RawTranscriptRow;
      if (parsed && typeof parsed === "object") rawRows.push(parsed);
    } catch {
      // Skip partial/corrupt row
    }
  }

  // Deduplicate transcript rows sharing the same step_index
  const rows: RawTranscriptRow[] = [];
  const stepPositions = new Map<number, number>();
  for (const row of rawRows) {
    if (typeof row.step_index === "number") {
      const existingPos = stepPositions.get(row.step_index);
      if (existingPos !== undefined) {
        rows[existingPos] = row;
        continue;
      }
      stepPositions.set(row.step_index, rows.length);
    }
    rows.push(row);
  }

  const { byStep } = loadHookTimings(dataDir, conversationId);

  let title = conversationId.slice(0, 8);
  let workspacePath: string | undefined;
  const initialContextSnapshot: InitialContextSnapshot = {
    systemMessages: [],
    contextSummary: "",
    additionalMetadata: "",
    userSettingsNotices: [],
    distinctTools: [],
    firstModel: "",
  };
  const toolNameSet = new Set<string>();

  const turns: TrajectoryTurn[] = [];
  const swimlanes: SwimlaneItem[] = [];
  let currentTurn: TrajectoryTurn | null = null;
  let pendingToolCalls: Array<{
    name: string;
    args?: Record<string, unknown>;
    planner: PlannerStepItem;
  }> = [];

  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let modelCallCount = 0;
  let toolCallCount = 0;
  let timelineCursorMs = 0;
  let timelineMaxEndMs = 0;
  let prevRowMs: number | null = null;

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx]!;
    const stepIndex = typeof row.step_index === "number" ? row.step_index : idx;
    const rowMs = row.created_at ? Date.parse(row.created_at) : NaN;
    if (prevRowMs !== null && Number.isFinite(rowMs) && rowMs >= prevRowMs) {
      const gapCap = row.type === "USER_INPUT" ? 800 : 400;
      timelineCursorMs += Math.min(gapCap, Math.max(40, rowMs - prevRowMs));
    } else if (idx > 0) {
      timelineCursorMs += row.type === "USER_INPUT" ? 600 : 200;
    }
    if (Number.isFinite(rowMs)) prevRowMs = rowMs;

    const nextRow = idx + 1 < rows.length ? rows[idx + 1] : undefined;
    const nextIsNewTurn = !nextRow || nextRow.type === "USER_INPUT";
    const nextRowMs =
      !nextIsNewTurn && nextRow?.created_at
        ? Date.parse(nextRow.created_at)
        : NaN;
    const fallbackDeltaMs =
      Number.isFinite(nextRowMs) && Number.isFinite(rowMs) && nextRowMs >= rowMs
        ? Math.min(45_000, Math.max(150, nextRowMs - rowMs))
        : 650;

    if (row.type === "USER_INPUT") {
      const rawUser = row.content || "";
      if (!workspacePath) {
        const extracted = extractWorkspaceFromText(rawUser);
        if (extracted) workspacePath = extracted;
      }
      if (turns.length === 0 && rawUser) {
        title = extractTitleFromFirstPrompt(rawUser, conversationId);
        const ctxSum = /<CONTEXT_SUMMARY>\s*([\s\S]*?)\s*<\/CONTEXT_SUMMARY>/.exec(rawUser);
        if (ctxSum?.[1]) initialContextSnapshot.contextSummary = ctxSum[1].trim();
        const addMeta = /<ADDITIONAL_METADATA>\s*([\s\S]*?)\s*<\/ADDITIONAL_METADATA>/.exec(rawUser);
        if (addMeta?.[1]) initialContextSnapshot.additionalMetadata = addMeta[1].trim();
        const settingsMatches = rawUser.matchAll(/<USER_SETTINGS_CHANGE>\s*([\s\S]*?)\s*<\/USER_SETTINGS_CHANGE>/g);
        for (const sm of settingsMatches) {
          if (sm[1]?.trim()) initialContextSnapshot.userSettingsNotices.push(sm[1].trim());
        }
      }
      pendingToolCalls = [];
      currentTurn = {
        turnIndex: turns.length + 1,
        createdAt: row.created_at || "",
        userText: extractUserRequestText(rawUser),
        mediaCount: Array.isArray(row.media) ? row.media.length : 0,
        contexts: [],
        plannerSteps: [],
        events: [],
        totalTokens: 0,
        totalDurationMs: 0,
      };
      turns.push(currentTurn);
      const laneOffset = timelineCursorMs;
      swimlanes.push({
        id: `in-${stepIndex}`,
        lane: "input",
        stepIndex,
        turnIndex: currentTurn.turnIndex,
        label: `Turn ${currentTurn.turnIndex} input`,
        status: row.status || "DONE",
        offsetMs: laneOffset,
        durationMs: 250,
        timingSource: "log_delta",
      });
      timelineCursorMs += 250;
      timelineMaxEndMs = Math.max(timelineMaxEndMs, laneOffset + 250);
      continue;
    }

    if (!currentTurn) {
      currentTurn = {
        turnIndex: 1,
        createdAt: row.created_at || "",
        userText: "(system start)",
        mediaCount: 0,
        contexts: [],
        plannerSteps: [],
        events: [],
        totalTokens: 0,
        totalDurationMs: 0,
      };
      turns.push(currentTurn);
    }

    if (row.type === "SYSTEM_MESSAGE") {
      const content = row.content || "";
      if (!workspacePath) {
        const extracted = extractWorkspaceFromText(content);
        if (extracted) workspacePath = extracted;
      }
      const cls = classifyContextMessage(content);
      const preview = content.length > 420 ? content.slice(0, 419) + "…" : content;
      const truncated =
        content.length > 420 ||
        (Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content"));

      if (turns.length <= 1 && currentTurn.plannerSteps.length === 0) {
        initialContextSnapshot.systemMessages.push({
          stepIndex,
          label: cls.label,
          category: cls.category,
          preview,
          fullText: content,
          truncated: Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content"),
        });
      }

      currentTurn.contexts.push({ stepIndex, preview, truncated });
      currentTurn.events.push({
        kind: "context",
        stepIndex,
        label: cls.label,
        category: cls.category,
        preview,
        truncated,
      });
      continue;
    }

    if (row.type === "PLANNER_RESPONSE" || "output_tokens" in row || "input_tokens" in row) {
      modelCallCount++;
      if (!initialContextSnapshot.firstModel && row.model) {
        initialContextSnapshot.firstModel = row.model;
      }
      const hookRec = byStep.get(stepIndex);
      const durationMs = hookRec ? hookRec.durationMs : fallbackDeltaMs;
      const timingSource: TimingSource = hookRec ? "hook_ms" : "log_delta";

      const inTok = Number(row.input_tokens || 0);
      const cacheTok = Number(row.cache_read_tokens || 0);
      const outTok = Number(row.output_tokens || 0);
      const promptTok = inTok + cacheTok;
      const hitRate = promptTok > 0 ? Math.round((cacheTok / promptTok) * 1000) / 10 : 0;
      const tokPerSec =
        durationMs >= 50 && outTok > 0
          ? Math.round((outTok / (durationMs / 1000)) * 10) / 10
          : null;

      totalInputTokens += inTok;
      totalCacheReadTokens += cacheTok;
      totalOutputTokens += outTok;
      currentTurn.totalTokens += inTok + cacheTok + outTok;
      currentTurn.totalDurationMs += durationMs;

      const plannerItem: PlannerStepItem = {
        stepIndex,
        model: row.model || "unknown",
        thinking: row.thinking || "",
        content: row.content || "",
        inputTokens: inTok,
        cacheReadTokens: cacheTok,
        outputTokens: outTok,
        cacheHitRate: hitRate,
        durationMs,
        tokPerSec,
        timingSource,
        truncated: Array.isArray(row.truncated_fields) && row.truncated_fields.length > 0,
        tools: [],
      };
      currentTurn.plannerSteps.push(plannerItem);

      const hasCalls = Array.isArray(row.tool_calls) && row.tool_calls.length > 0;
      const phaseLabel = hasCalls
        ? plannerItem.content
          ? "Explain & call tools"
          : "Plan & call tools"
        : "Final reply";
      currentTurn.events.push({
        kind: "model",
        stepIndex,
        step: plannerItem,
        phaseLabel,
      });

      pendingToolCalls = hasCalls
        ? row.tool_calls!.map((tc) => {
            if (tc.name) toolNameSet.add(tc.name);
            return {
              name: tc.name || "tool",
              args: tc.args,
              planner: plannerItem,
            };
          })
        : [];

      const laneOffset = timelineCursorMs;
      const laneDur = Math.min(20_000, Math.max(150, durationMs));
      swimlanes.push({
        id: `m-${stepIndex}`,
        lane: "model",
        stepIndex,
        turnIndex: currentTurn.turnIndex,
        label: row.model || "model",
        status: row.status || "DONE",
        offsetMs: laneOffset,
        durationMs,
        timingSource,
        tokens: outTok,
      });
      timelineCursorMs += laneDur;
      timelineMaxEndMs = Math.max(timelineMaxEndMs, laneOffset + laneDur);
      continue;
    }

    if (row.type === "GENERIC") {
      toolCallCount++;
      const matchedCall = pendingToolCalls.shift();
      const toolName = matchedCall?.name || "tool_step";
      toolNameSet.add(toolName);
      const friendlySummary = summarizeToolCall(toolName, matchedCall?.args);
      const rawOut = row.content || "";
      const hookRec = byStep.get(stepIndex);
      const nativeMs = extractNativeToolDurationMs(rawOut);
      const durationMs = hookRec
        ? hookRec.durationMs
        : nativeMs !== null
          ? nativeMs
          : fallbackDeltaMs;
      const timingSource: TimingSource = hookRec
        ? "hook_ms"
        : nativeMs !== null
          ? "native_ts"
          : "log_delta";
      const outPreview = rawOut.length > 360 ? rawOut.slice(0, 359) + "…" : rawOut;
      const truncated =
        rawOut.length > 360 ||
        (Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content"));

      const toolItem: ToolCallItem = {
        stepIndex,
        toolName,
        friendlySummary,
        argsPreview: formatArgsPreview(matchedCall?.args),
        outputPreview: outPreview,
        status: row.status || "DONE",
        durationMs,
        timingSource,
        truncated,
        subagentConvId: detectSubagentConvId(toolName, rawOut),
      };

      if (matchedCall) {
        matchedCall.planner.tools.push(toolItem);
      } else {
        const lastPlanner = currentTurn.plannerSteps[currentTurn.plannerSteps.length - 1];
        if (lastPlanner) {
          lastPlanner.tools.push(toolItem);
        } else {
          currentTurn.plannerSteps.push({
            stepIndex,
            model: "system",
            thinking: "",
            content: "",
            inputTokens: 0,
            cacheReadTokens: 0,
            outputTokens: 0,
            cacheHitRate: 0,
            durationMs: null,
            tokPerSec: null,
            timingSource: null,
            truncated: false,
            tools: [toolItem],
          });
        }
      }

      currentTurn.events.push({
        kind: "tool",
        stepIndex,
        tool: toolItem,
        friendlySummary,
      });

      currentTurn.totalDurationMs += durationMs;
      const laneOffset = timelineCursorMs;
      const laneDur = Math.min(12_000, Math.max(120, durationMs));
      swimlanes.push({
        id: `t-${stepIndex}`,
        lane: "tool",
        stepIndex,
        turnIndex: currentTurn.turnIndex,
        label: toolName,
        status: row.status || "DONE",
        offsetMs: laneOffset,
        durationMs,
        timingSource,
      });
      timelineCursorMs += laneDur;
      timelineMaxEndMs = Math.max(timelineMaxEndMs, laneOffset + laneDur);
    }
  }

  initialContextSnapshot.distinctTools = Array.from(toolNameSet);
  initialContextSnapshot.workspacePath = workspacePath;

  const totalPrompt = totalInputTokens + totalCacheReadTokens;
  const avgCacheHitRate =
    totalPrompt > 0 ? Math.round((totalCacheReadTokens / totalPrompt) * 1000) / 10 : 0;
  const activeDurationSum = turns.reduce((acc, t) => acc + t.totalDurationMs, 0);

  return {
    conversationId,
    title,
    workspacePath,
    totalDurationMs: activeDurationSum,
    timelineSpanMs: Math.max(1000, timelineMaxEndMs),
    turnCount: turns.length,
    modelCallCount,
    toolCallCount,
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    avgCacheHitRate,
    initialContextSnapshot,
    swimlanes,
    turns,
    bookmarks,
  };
}

export function loadConversationTrajectory(
  conversationId: string,
  dataDir: string,
): ParsedTrajectory {
  const tp = resolveTranscriptFile(conversationId, false);
  return parseTrajectoryFromFile(conversationId, tp, dataDir);
}

export async function getFullStepPayload(
  conversationId: string,
  stepIndex: number,
): Promise<{ found: boolean; stepIndex: number; row?: RawTranscriptRow }> {
  const fullPath = resolveTranscriptFile(conversationId, true);
  if (!fs.existsSync(fullPath)) {
    return { found: false, stepIndex };
  }
  const stream = fs.createReadStream(fullPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let latestMatch: RawTranscriptRow | undefined;
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      if (!line.includes(`"step_index":${stepIndex}`) && !line.includes(`"step_index": ${stepIndex}`)) {
        continue;
      }
      try {
        const parsed = JSON.parse(line) as RawTranscriptRow;
        if (parsed.step_index === stepIndex) {
          latestMatch = parsed;
        }
      } catch {
        // Ignore malformed line
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return latestMatch ? { found: true, stepIndex, row: latestMatch } : { found: false, stepIndex };
}

// ---------------------------------------------------------------------------
// Bookmark Store
// ---------------------------------------------------------------------------

function getBookmarksFile(dataDir: string): string {
  return path.join(dataDir, "bookmarks.json");
}

export function listBookmarks(
  dataDir: string,
  conversationId?: string | null,
): BookmarkItem[] {
  const raw = readJsonSafeSync<{ items?: BookmarkItem[] }>(getBookmarksFile(dataDir), {});
  const items = Array.isArray(raw.items) ? raw.items : [];
  if (!conversationId) return items;
  return items.filter((b) => b.conversationId === conversationId);
}

export function toggleBookmark(
  dataDir: string,
  input: {
    conversationId: string;
    turnIndex: number;
    stepIndex: number;
    title: string;
    preview: string;
    note?: string;
  },
): { action: "added" | "removed"; items: BookmarkItem[] } {
  return withLockSync(dataDir, () => {
    const file = getBookmarksFile(dataDir);
    const raw = readJsonSafeSync<{ items?: BookmarkItem[] }>(file, {});
    const items = Array.isArray(raw.items) ? raw.items : [];
    const existingIdx = items.findIndex(
      (b) => b.conversationId === input.conversationId && b.turnIndex === input.turnIndex,
    );
    let action: "added" | "removed" = "added";
    if (existingIdx !== -1) {
      items.splice(existingIdx, 1);
      action = "removed";
    } else {
      items.unshift({
        id: crypto.randomBytes(4).toString("hex"),
        conversationId: input.conversationId,
        turnIndex: input.turnIndex,
        stepIndex: input.stepIndex,
        title: input.title || `Turn #${input.turnIndex}`,
        preview: input.preview.slice(0, 240),
        note: input.note,
        createdAt: new Date().toISOString(),
      });
    }
    atomicWriteJsonSync(file, { items });
    return {
      action,
      items: items.filter((b) => b.conversationId === input.conversationId),
    };
  });
}
