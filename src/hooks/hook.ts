import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteJsonSync,
  getBrainRoot,
  loadSettings,
  readJsonSafeSync,
  resolveDataDir,
} from "../core/fs-lock";
import { detectGitBranch, resolveProjectIdentity } from "../core/git-utils";
import {
  addTrackEntry,
  buildSessionSnapshot,
  collectNewEntriesDelta,
  listSuggestions,
  loadSessionState,
  saveSessionState,
} from "../core/memory-store";
import { listAllSkills } from "../core/skill-manager";
import { listAllTodosForUI } from "../core/todo-store";
import type { ActiveSessionInfo, SessionState } from "../core/types";
import {
  appendHookTiming,
  extractTitleFromFirstPrompt,
  extractUserRequestText,
} from "../trace/trajectory";

export interface HookPayload {
  hookEventName?: string;
  conversationId?: string;
  workspacePaths?: string[];
  transcriptPath?: string;
  artifactDirectoryPath?: string;
  modelName?: string;
  lastUserInput?: string;
  cwd?: string;
  invocationNum?: number;
  initialNumSteps?: number;
  stepIdx?: number;
  error?: string;
  terminationReason?: string;
  continuationActive?: boolean;
  toolCall?: {
    id?: string;
    name?: string;
    args?: Record<string, unknown>;
  };
}

interface ActiveInvocationMap {
  [convId: string]: {
    tPre: number;
    prevMaxStep: number;
    prevLineCount: number;
    transcriptPath: string;
    modelName?: string;
  };
}

function extractEditedFilesFromArgs(
  toolName: string,
  args: Record<string, unknown> | undefined,
): string[] {
  if (!args) return [];
  const clean = (v: unknown) =>
    typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1") : "";
  if (toolName === "write_file" || toolName === "edit_file") {
    const p = clean(args.Path || args.TargetFile);
    return p ? [path.basename(p)] : [];
  }
  if (toolName.includes("apply_edits") && Array.isArray(args.edits)) {
    return (args.edits as Array<{ path?: string }>)
      .map((e) => clean(e?.path))
      .filter(Boolean)
      .map((p) => path.basename(p));
  }
  return [];
}

function updateActiveSessionTracker(
  dataDir: string,
  payload: HookPayload,
  session: SessionState | null,
  isRunning: boolean,
): void {
  const convId = payload.conversationId?.trim();
  const activeFile = path.join(dataDir, "active_session.json");
  const prev = readJsonSafeSync<ActiveSessionInfo | null>(activeFile, null);
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || prev?.lsAddress;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || prev?.csrfToken;

  if (!convId) {
    if (lsAddress || csrfToken) {
      atomicWriteJsonSync(activeFile, {
        ...(prev || {
          conversationId: "",
          workspacePath: "",
          projectId: "",
          projectName: "",
          isRunning: false,
          updatedAt: Date.now(),
        }),
        lsAddress,
        csrfToken,
        updatedAt: Date.now(),
      });
    }
    return;
  }

  const tp = resolveTranscriptPath(payload, convId);
  if (isTranscriptSubagent(tp)) {
    if (prev) {
      atomicWriteJsonSync(activeFile, {
        ...prev,
        lsAddress: lsAddress || prev.lsAddress,
        csrfToken: csrfToken || prev.csrfToken,
        updatedAt: Date.now(),
      });
    }
    return;
  }

  const ws = payload.workspacePaths?.[0] || payload.cwd || session?.workspacePath || prev?.workspacePath || "";
  const derivedTitle =
    session?.title ||
    (prev?.conversationId === convId ? prev.title : "") ||
    (payload.lastUserInput ? extractTitleFromFirstPrompt(payload.lastUserInput, convId) : "");
  if (session && derivedTitle && session.title !== derivedTitle) {
    session.title = derivedTitle;
    saveSessionState(dataDir, session);
  }

  const info: ActiveSessionInfo = {
    conversationId: convId,
    workspacePath: ws,
    projectId: session?.projectId || prev?.projectId || "",
    projectName: session?.projectName || (ws ? path.basename(ws) : prev?.projectName || ""),
    title: derivedTitle || undefined,
    isRunning,
    lsAddress,
    csrfToken,
    updatedAt: Date.now(),
  };
  atomicWriteJsonSync(activeFile, info);
}

const MAX_STDIN_BYTES = 512 * 1024;

async function readStdin(timeoutMs = 1200): Promise<string> {
  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const tryParseComplete = (buf: Buffer): boolean => {
      for (let i = buf.length - 1; i >= 0; i--) {
        const b = buf[i]!;
        if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
        if (b !== 0x7d) return false;
        break;
      }
      const txt = Buffer.concat(chunks).toString("utf8").trim();
      if (!txt.startsWith("{") || !txt.endsWith("}")) return false;
      try {
        JSON.parse(txt);
        return true;
      } catch {
        return false;
      }
    };

    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.off("data", onData);
      process.stdin.off("end", finish);
      process.stdin.off("close", finish);
      process.stdin.off("error", finish);
      process.stdin.on("error", () => {});
      process.stdin.pause();
      if (typeof (process.stdin as { unref?: () => void }).unref === "function") {
        (process.stdin as { unref: () => void }).unref();
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };

    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      if (total + buf.length > MAX_STDIN_BYTES) {
        chunks.push(buf.subarray(0, Math.max(0, MAX_STDIN_BYTES - total)));
        finish();
        return;
      }
      chunks.push(buf);
      total += buf.length;
      if (tryParseComplete(buf)) finish();
    };

    const timer = setTimeout(finish, timeoutMs);
    timer.unref();
    process.stdin.on("data", onData);
    process.stdin.on("end", finish);
    process.stdin.on("close", finish);
    process.stdin.on("error", finish);
  });
}

function writeAndExit(obj: Record<string, unknown>): void {
  const out = JSON.stringify(obj) + "\n";
  let doneCalled = false;
  const done = () => {
    if (doneCalled) return;
    doneCalled = true;
    process.exit(0);
  };
  const failsafe = setTimeout(done, 150);
  failsafe.unref();
  process.stdout.on("error", done);
  try {
    process.stdout.write(out, done);
  } catch {
    done();
  }
}

function resolveTranscriptPath(payload: HookPayload, convId: string): string {
  if (payload.transcriptPath?.trim()) {
    const tp = path.resolve(payload.transcriptPath.trim());
    if (path.basename(tp) === "transcript_full.jsonl") {
      const compact = path.join(path.dirname(tp), "transcript.jsonl");
      if (fs.existsSync(compact)) return compact;
    }
    return tp;
  }
  return path.join(getBrainRoot(), convId, ".system_generated", "logs", "transcript.jsonl");
}

function readTranscriptRows(transcriptPath: string): Array<Record<string, unknown>> {
  if (!fs.existsSync(transcriptPath)) return [];
  try {
    const lines = fs.readFileSync(transcriptPath, "utf8").split(/\r?\n/).filter(Boolean);
    const rows: Array<Record<string, unknown>> = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj && typeof obj === "object") rows.push(obj);
      } catch {
        // Ignore partial line
      }
    }
    return rows;
  } catch {
    return [];
  }
}

function findNewModelStep(
  rows: Array<Record<string, unknown>>,
  prevMaxStep: number,
  prevLineCount: number,
): Record<string, unknown> | null {
  if (prevLineCount >= 0 && rows.length > prevLineCount) {
    for (let i = rows.length - 1; i >= prevLineCount; i--) {
      const r = rows[i]!;
      if ("output_tokens" in r || "input_tokens" in r) return r;
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i]!;
    const idx = typeof r.step_index === "number" ? r.step_index : -1;
    if (idx > prevMaxStep && ("output_tokens" in r || "input_tokens" in r)) return r;
  }
  return null;
}

function ensureSession(payload: HookPayload, dataDir: string): SessionState | null {
  const convId = payload.conversationId?.trim();
  if (!convId) return null;
  const existing = loadSessionState(dataDir, convId);
  const ws = payload.workspacePaths?.[0] || payload.cwd || existing?.workspacePath || "";
  if (existing && (!ws || existing.workspacePath === ws)) return existing;
  const { state } = buildSessionSnapshot(convId, ws, dataDir);
  return state;
}

function isTranscriptSubagent(transcriptPath: string): boolean {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return false;
  let fd: number | null = null;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString("utf8");
    const firstUserLine = head
      .split(/\r?\n/)
      .find((l) => l.includes('"USER_INPUT"') || l.includes('"type":"USER_INPUT"'));
    if (!firstUserLine) return false;
    return !firstUserLine.includes("<USER_REQUEST>") && !firstUserLine.includes("<CONTEXT_SUMMARY>");
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore
      }
    }
  }
}

export async function handleHookPayload(
  payload: HookPayload,
  dataDirArg?: string,
): Promise<Record<string, unknown>> {
  const dataDir = resolveDataDir(dataDirArg);
  const event = payload.hookEventName || "";
  const convId = payload.conversationId?.trim() || "";
  const ws = payload.workspacePaths?.[0] || payload.cwd || "";

  if (event === "SessionStart") {
    if (!convId && !ws) return {};
    const { text, state } = buildSessionSnapshot(convId || `anon-${Date.now()}`, ws, dataDir);
    updateActiveSessionTracker(dataDir, payload, state, true);
    return {
      injectSteps: [{ systemMessage: { systemMessage: text } }],
    };
  }

  if (event === "PreInvocation") {
    if (convId) {
      const tp = resolveTranscriptPath(payload, convId);
      const rows = readTranscriptRows(tp);
      let prevMax = -1;
      for (const r of rows) {
        if (typeof r.step_index === "number" && r.step_index > prevMax) {
          prevMax = r.step_index;
        }
      }
      const invFile = path.join(dataDir, "active_invocations.json");
      const invMap = readJsonSafeSync<ActiveInvocationMap>(invFile, {});
      invMap[convId] = {
        tPre: Date.now(),
        prevMaxStep: prevMax,
        prevLineCount: rows.length,
        transcriptPath: tp,
        modelName: payload.modelName,
      };
      atomicWriteJsonSync(invFile, invMap);

      const session = ensureSession(payload, dataDir);
      updateActiveSessionTracker(dataDir, payload, session, true);
      if (session) {
        const { deltaText } = collectNewEntriesDelta(session, dataDir, []);
        if (deltaText) {
          return {
            injectSteps: [{ systemMessage: { systemMessage: deltaText } }],
            terminationBehavior: "",
          };
        }
      }
    }
    return {};
  }

  if (event === "PostInvocation") {
    if (!convId) return {};
    const invFile = path.join(dataDir, "active_invocations.json");
    const invMap = readJsonSafeSync<ActiveInvocationMap>(invFile, {});
    const rec = invMap[convId];
    if (rec) {
      delete invMap[convId];
      atomicWriteJsonSync(invFile, invMap);
    }

    const tPost = Date.now();
    const tPre = rec?.tPre || tPost - 400;
    const durationMs = Math.max(25, tPost - tPre);
    const tp = rec?.transcriptPath || resolveTranscriptPath(payload, convId);
    const prevMax = rec?.prevMaxStep ?? -1;
    const prevLines = rec?.prevLineCount ?? -1;

    let step: Record<string, unknown> | null = null;
    for (const delay of [0, 30]) {
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
      const rows = readTranscriptRows(tp);
      step = findNewModelStep(rows, prevMax, prevLines);
      if (step) break;
    }

    const sessionForTracker = ensureSession(payload, dataDir);
    updateActiveSessionTracker(
      dataDir,
      payload,
      sessionForTracker,
      Boolean(step && Array.isArray(step.tool_calls) && step.tool_calls.length > 0),
    );

    if (step && typeof step.step_index === "number") {
      appendHookTiming(dataDir, {
        kind: "model",
        conversationId: convId,
        stepIndex: step.step_index,
        durationMs,
        timestampMs: tPost,
      });

      const hasTools = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
      const settings = loadSettings(dataDir);
      const session = sessionForTracker;
      if (
        session &&
        !hasTools &&
        settings.inlineBadgeMode !== "off" &&
        session.lastInlineBadgeStep !== step.step_index
      ) {
        const pendingMem = listSuggestions(dataDir, { projectId: session.projectId }).length;
        const pendingSkills = listAllSkills(dataDir, session.workspacePath).filter(
          (s) => s.scope === "pending",
        ).length;
        const dueTodos = listAllTodosForUI(dataDir, {
          workspacePath: session.workspacePath,
        }).dueTodayCount;
        const totalPending = pendingMem + pendingSkills;

        if (settings.inlineBadgeMode === "always" || totalPending > 0 || dueTodos > 0) {
          session.lastInlineBadgeStep = step.step_index;
          saveSessionState(dataDir, session);
          const parts: string[] = [];
          if (totalPending > 0) parts.push(`🔴 Pending suggestions: **${totalPending}**`);
          if (dueTodos > 0) parts.push(`📅 Due/overdue todos: **${dueTodos}**`);
          if (parts.length === 0) parts.push("✅ Memory Harness memory & trajectory synced");
          const badge = `🧠 **Memory Harness** · ${parts.join(" · ")} *(Open **Memory Harness** in the right Aux Pane to view/approve)*`;
          return {
            injectSteps: [
              {
                systemMessage: {
                  systemMessage: "",
                  metadata: { user_markdown: badge },
                },
              },
            ],
            terminationBehavior: "",
          };
        }
      }
    }
    return {};
  }

  if (event === "Stop") {
    if (convId && !payload.continuationActive) {
      const settings = loadSettings(dataDir);
      const session = ensureSession(payload, dataDir);
      updateActiveSessionTracker(dataDir, payload, session, false);
      if (session) {
        session.turnsSinceReview = (session.turnsSinceReview || 0) + 1;

        if (settings.autoJournalEnabled) {
          const tp = resolveTranscriptPath(payload, convId);
          const rawRows = readTranscriptRows(tp);
          const rows: Array<Record<string, unknown>> = [];
          const posMap = new Map<number, number>();
          for (const r of rawRows) {
            if (typeof r.step_index === "number") {
              const p = posMap.get(r.step_index);
              if (p !== undefined) {
                rows[p] = r;
                continue;
              }
              posMap.set(r.step_index, rows.length);
            }
            rows.push(r);
          }

          let turnIdx = 0;
          let lastUserText = "";
          let lastAssistantText = "";
          let loggedProjectInTurn = false;
          const editedFiles = new Set<string>();

          const unq = (v: unknown) =>
            typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1") : "";

          for (const row of rows) {
            if (row.type === "USER_INPUT") {
              turnIdx++;
              lastUserText = extractUserRequestText(String(row.content || ""));
              if (turnIdx === 1 && !session.title && lastUserText) {
                session.title = extractTitleFromFirstPrompt(lastUserText, convId);
              }
              lastAssistantText = "";
              loggedProjectInTurn = false;
              editedFiles.clear();
            } else if (row.type === "PLANNER_RESPONSE") {
              if (typeof row.content === "string" && row.content.trim()) {
                lastAssistantText = row.content.trim();
              }
              if (Array.isArray(row.tool_calls)) {
                for (const tc of row.tool_calls as Array<{ name?: string; args?: Record<string, unknown> }>) {
                  if (tc.name === "memory") {
                    const act = unq(tc.args?.action);
                    const tgt = unq(tc.args?.target);
                    if (act === "add" && tgt === "project") {
                      loggedProjectInTurn = true;
                    }
                  }
                  for (const fn of extractEditedFilesFromArgs(tc.name || "", tc.args)) {
                    editedFiles.add(fn);
                  }
                }
              }
            }
          }

          if (
            turnIdx > 0 &&
            turnIdx > (session.lastJournaledTurnIdx ?? -1) &&
            lastUserText &&
            !loggedProjectInTurn
          ) {
            session.lastJournaledTurnIdx = turnIdx;
            const cleanIntent = lastUserText.replace(/\s+/g, " ").trim().slice(0, 100);
            const cleanOut = lastAssistantText
              ? lastAssistantText.split(/\r?\n/).find((l) => l.trim())?.replace(/[#*`]/g, "").trim().slice(0, 90) || ""
              : "";
            const filesTag =
              editedFiles.size > 0
                ? ` [files: ${Array.from(editedFiles).slice(0, 4).join(", ")}]`
                : "";
            const journalLine = `[auto] ${cleanIntent}${cleanOut ? ` -> ${cleanOut}` : ""}${filesTag}`;
            const branch = session.workspacePath ? detectGitBranch(session.workspacePath) : null;
            const projMeta = session.workspacePath
              ? resolveProjectIdentity(session.workspacePath, dataDir)
              : null;

            if (projMeta) {
              addTrackEntry("project", dataDir, {
                content: journalLine,
                projectMeta: projMeta,
                gitBranch: branch,
                skipDedup: true,
              });
            }
            addTrackEntry("daily", dataDir, {
              content: journalLine,
              projectMeta: projMeta,
              gitBranch: branch,
              skipDedup: true,
            });
          } else if (loggedProjectInTurn && turnIdx > (session.lastJournaledTurnIdx ?? -1)) {
            session.lastJournaledTurnIdx = turnIdx;
          }
        }
        saveSessionState(dataDir, session);
      }
    }
    return { decision: "allow" };
  }

  // Defensive backward compatibility: if an already-running session still holds
  // a cached legacy hooks.json registration for PreToolUse, explicitly return
  // {"decision":"allow"} instead of {} so Antigravity never blocks tool calls.
  if (event === "PreToolUse") {
    return { decision: "allow" };
  }
  if (event === "PostToolUse") {
    return {};
  }

  return {};
}

export async function runHookCli(): Promise<void> {
  let fallbackEvent = "";
  try {
    const raw = (await readStdin(1200)).trim();
    if (!raw) {
      writeAndExit({});
      return;
    }
    const m = /"hookEventName"\s*:\s*"([^"]+)"/.exec(raw);
    if (m?.[1]) fallbackEvent = m[1];
    const payload = JSON.parse(raw) as HookPayload;
    fallbackEvent = payload.hookEventName || fallbackEvent;
    const result = await handleHookPayload(payload);
    writeAndExit(result);
  } catch {
    if (fallbackEvent === "PreToolUse" || fallbackEvent === "Stop") {
      writeAndExit({ decision: "allow" });
    } else {
      writeAndExit({});
    }
  }
}
