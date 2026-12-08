import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteJsonSync,
  canonicalizePath,
  getBrainRoot,
  readJsonSafeSync,
} from "./fs-lock";
import { resolveProjectIdentity } from "./git-utils";
import { listRecordedSessions } from "./memory-store";
import type { ActiveSessionInfo, ProjectMeta } from "./types";

export interface ConversationSummary {
  conversationId: string;
  title: string;
  promptTitle?: string;
  workspacePath?: string;
  projectName?: string;
  projectId?: string;
  updatedAtMs: number;
  updatedAtIso: string;
  model?: string;
  isSubagent?: boolean;
  isRunning?: boolean;
}

export interface FocusedSessionResolution {
  activeConvId: string;
  activeConvTitle: string;
  currentSessionConvId: string;
  isRunning: boolean;
  workspacePath: string | null;
  projectMeta: ProjectMeta | null;
  matchSource: "pinned" | "window_title" | "active_hook" | "recent_transcript" | "none";
  focusedWindowTitle?: string | null;
  recentSessions: ConversationSummary[];
}

interface LsConversationEntry {
  id: string;
  title?: string;
  projectId?: string;
  runState?: string;
  updateTimeMs?: number;
}

interface CachedConvMeta {
  title: string;
  projectId?: string;
  updateTimeMs?: number;
  workspacePath?: string;
}

const USER_REQ_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/;

export function extractUserRequestText(raw: string): string {
  const m = USER_REQ_RE.exec(raw);
  const text = m ? m[1]! : raw;
  return text.replace(/@\[[^\]]+\]\s*/g, "").trim();
}

export function extractTitleFromFirstPrompt(raw: string, fallbackId: string): string {
  const cleaned = extractUserRequestText(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return fallbackId.slice(0, 8);
  return cleaned.length > 52 ? cleaned.slice(0, 51) + "…" : cleaned;
}

export function isTopLevelTranscript(transcriptPath: string): {
  topLevel: boolean;
  firstUserContent: string;
  workspaceHint: string;
  firstModel: string;
} {
  if (!transcriptPath || !fs.existsSync(transcriptPath)) {
    return { topLevel: false, firstUserContent: "", workspaceHint: "", firstModel: "" };
  }
  let fd: number | null = null;
  try {
    fd = fs.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(196 * 1024);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    const slice = buf.subarray(0, bytesRead).toString("utf8");
    const lines = slice.split(/\r?\n/).slice(0, 18).filter(Boolean);

    let sawUserInput = false;
    let hasUserRequestOrSummary = false;
    let firstUserContent = "";
    let workspaceHint = "";
    let firstModel = "";

    for (const line of lines) {
      try {
        const obj = JSON.parse(line) as {
          type?: string;
          content?: string;
          model?: string;
        };
        if (obj.type === "USER_INPUT" && typeof obj.content === "string") {
          sawUserInput = true;
          if (!firstUserContent) firstUserContent = obj.content;
          if (obj.content.includes("<USER_REQUEST>") || obj.content.includes("<CONTEXT_SUMMARY>")) {
            hasUserRequestOrSummary = true;
          }
          const extracted = extractWorkspaceFromText(obj.content);
          if (extracted && !workspaceHint) workspaceHint = extracted;
        }
        if (obj.type === "SYSTEM_MESSAGE" && typeof obj.content === "string" && !workspaceHint) {
          const extracted = extractWorkspaceFromText(obj.content);
          if (extracted) workspaceHint = extracted;
        }
        if (!firstModel && obj.model) firstModel = obj.model;
      } catch {
        // Partial final line in head chunk is safe to ignore
      }
    }

    const topLevel = !sawUserInput ? false : hasUserRequestOrSummary;
    return { topLevel, firstUserContent, workspaceHint, firstModel };
  } catch {
    return { topLevel: false, firstUserContent: "", workspaceHint: "", firstModel: "" };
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

export function extractWorkspaceFromText(text: string): string {
  if (!text) return "";
  const patterns: RegExp[] = [
    /\[Memory Harness Context\]\s*[\r\n]+Project:\s*[^\r\n(]+\(([A-Za-z]:[^\r\n)]+|\/[^\r\n)]+)\)/,
    /Workspace:\s*([A-Za-z]:[^\r\n]+|\/[^\r\n]+)/,
    /Command Working Directory:\s*([A-Za-z]:[^\r\n]+|\/[^\r\n]+)/,
    /Active Workspaces:\s*(?:\r?\n)+\s*-\s*([A-Za-z]:[^\r\n]+|\/[^\r\n]+)/,
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (m && m[1]) {
      const candidate = m[1].trim().replace(/[",]+$/, "");
      if (candidate && candidate !== "(no workspace)") {
        return candidate;
      }
    }
  }
  return "";
}

export function resolveWorkspaceForConversation(
  conversationId: string,
  dataDir: string,
): string | null {
  if (!conversationId) return null;
  const safe = conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const sessionFile = path.join(dataDir, "sessions", `${safe}.json`);
  const sess = readJsonSafeSync<{ workspacePath?: string } | null>(sessionFile, null);
  if (sess?.workspacePath?.trim()) {
    return canonicalizePath(sess.workspacePath);
  }

  const active = readJsonSafeSync<ActiveSessionInfo | null>(
    path.join(dataDir, "active_session.json"),
    null,
  );
  if (active && active.conversationId === conversationId && active.workspacePath?.trim()) {
    return canonicalizePath(active.workspacePath);
  }

  const tp = path.join(getBrainRoot(), conversationId, ".system_generated", "logs", "transcript.jsonl");
  if (fs.existsSync(tp)) {
    const info = isTopLevelTranscript(tp);
    if (info.workspaceHint) {
      return canonicalizePath(info.workspaceHint);
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// On-Demand Lightweight Antigravity Window Title Watcher
// ---------------------------------------------------------------------------

let mockFocusedWindowTitle: string | null | undefined = undefined;
let watcherProc: ChildProcess | null = null;
let watcherIdleTimer: ReturnType<typeof setTimeout> | null = null;
let cachedWindowCaption: { title: string; updatedAt: number } = { title: "", updatedAt: 0 };
let exitHookRegistered = false;

export function setMockFocusedWindowTitle(title: string | null | undefined): void {
  mockFocusedWindowTitle = title;
}

export function stopWindowTitleWatcher(): void {
  if (watcherIdleTimer) {
    clearTimeout(watcherIdleTimer);
    watcherIdleTimer = null;
  }
  if (watcherProc) {
    try {
      watcherProc.kill();
    } catch {
      // Ignore
    }
    watcherProc = null;
  }
}

export function touchWindowTitleWatcher(): void {
  if (mockFocusedWindowTitle !== undefined) return;
  if (process.platform !== "win32") return;
  if (process.env.ANTIGRAVITY_NO_WINDOW_WATCHER === "1") return;

  if (watcherIdleTimer) clearTimeout(watcherIdleTimer);
  watcherIdleTimer = setTimeout(() => {
    stopWindowTitleWatcher();
  }, 30_000);
  if (typeof watcherIdleTimer.unref === "function") watcherIdleTimer.unref();

  if (watcherProc && !watcherProc.killed) return;

  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once("exit", () => stopWindowTitleWatcher());
  }

  // Single lightweight resident PowerShell poll stream (auto-terminates after 30s UI inactivity).
  const psScript = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    "Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; public static class AgyWinProbe { [DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow(); [DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); [DllImport(\"user32.dll\", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int count); }' -ErrorAction SilentlyContinue",
    "while ($true) {",
    "  $t = ''",
    "  try {",
    "    $fg = [AgyWinProbe]::GetForegroundWindow()",
    "    if ($fg -ne [IntPtr]::Zero) {",
    "      [uint32]$fpid = 0",
    "      [void][AgyWinProbe]::GetWindowThreadProcessId($fg, [ref]$fpid)",
    "      $p = Get-Process -Id $fpid -ErrorAction SilentlyContinue",
    "      if ($p -and $p.ProcessName -eq 'Antigravity') {",
    "        $sb = New-Object System.Text.StringBuilder 512",
    "        [void][AgyWinProbe]::GetWindowText($fg, $sb, $sb.Capacity)",
    "        $t = $sb.ToString()",
    "      }",
    "    }",
    "    if (-not $t) {",
    "      $ap = Get-Process -Name Antigravity -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle } | Select-Object -First 1",
    "      if ($ap) { $t = $ap.MainWindowTitle }",
    "    }",
    "  } catch {}",
    "  [Console]::Out.WriteLine(($t -replace '[\\r\\n]+', ' '))",
    "  [Console]::Out.Flush()",
    "  Start-Sleep -Milliseconds 850",
    "}",
  ].join("; ");

  try {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true,
      },
    );
    watcherProc = child;
    let buf = "";
    child.stdout?.on("data", (chunk: Buffer | string) => {
      buf += chunk.toString();
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        cachedWindowCaption = { title: line, updatedAt: Date.now() };
        nl = buf.indexOf("\n");
      }
    });
    child.on("exit", () => {
      if (watcherProc === child) watcherProc = null;
    });
    child.on("error", () => {
      if (watcherProc === child) watcherProc = null;
    });
    if (typeof child.unref === "function") child.unref();
  } catch {
    // Best-effort only
  }
}

export async function primeWindowTitleOnce(maxWaitMs = 260): Promise<void> {
  touchWindowTitleWatcher();
  if (mockFocusedWindowTitle !== undefined || cachedWindowCaption.updatedAt > 0) return;
  if (process.platform !== "win32" || process.env.ANTIGRAVITY_NO_WINDOW_WATCHER === "1") return;
  await new Promise<void>((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (cachedWindowCaption.updatedAt > 0 || Date.now() - start >= maxWaitMs) {
        clearInterval(timer);
        resolve();
      }
    }, 35);
    if (typeof timer.unref === "function") timer.unref();
  });
}

export function getFocusedAntigravityTitle(): string | null {
  if (mockFocusedWindowTitle !== undefined) return mockFocusedWindowTitle;
  if (cachedWindowCaption.updatedAt > 0 && Date.now() - cachedWindowCaption.updatedAt < 15_000) {
    return cachedWindowCaption.title || null;
  }
  return null;
}

export function normalizeWindowCaption(raw: string): {
  clean: string;
  isTruncatedPrefix: boolean;
} {
  let s = (raw || "")
    .replace(/[\u200e\u200f\u202a-\u202e]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  s = s.replace(/\s*[-—|]\s*Antigravity(?:\s+2\.0)?$/i, "").trim();
  const generic = new Set(["", "antigravity", "welcome", "settings", "getting started"]);
  if (generic.has(s.toLowerCase())) {
    return { clean: "", isTruncatedPrefix: false };
  }
  const isTruncatedPrefix = /(\.\.\.|…)$/.test(s);
  const clean = s.replace(/(?:\.\.\.|…)+$/, "").trim();
  return { clean, isTruncatedPrefix };
}

// ---------------------------------------------------------------------------
// Language Server & Disk Conversation Index Cache
// ---------------------------------------------------------------------------

let lsCache: { fetchedAt: number; entries: LsConversationEntry[] | null } = {
  fetchedAt: 0,
  entries: null,
};
let lastMetaPersistAt = 0;

function readLsEndpoint(dataDir: string): { lsAddress: string; csrfToken: string } | null {
  const active = readJsonSafeSync<ActiveSessionInfo | null>(
    path.join(dataDir, "active_session.json"),
    null,
  );
  const hint = readJsonSafeSync<{ lsAddress?: string; csrfToken?: string } | null>(
    path.join(dataDir, "ls_endpoint.json"),
    null,
  );
  const lsAddress =
    process.env.ANTIGRAVITY_LS_ADDRESS?.trim() ||
    active?.lsAddress?.trim() ||
    hint?.lsAddress?.trim() ||
    "";
  const csrfToken =
    process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() ||
    active?.csrfToken?.trim() ||
    hint?.csrfToken?.trim() ||
    "";
  if (!lsAddress) return null;
  return { lsAddress, csrfToken };
}

export async function queryLanguageServerConversations(
  dataDir: string,
): Promise<LsConversationEntry[] | null> {
  const now = Date.now();
  if (now - lsCache.fetchedAt < 1200) {
    return lsCache.entries;
  }
  const ep = readLsEndpoint(dataDir);
  if (!ep) {
    lsCache = { fetchedAt: now, entries: null };
    return null;
  }

  try {
    const resp = await fetch(
      `http://${ep.lsAddress}/product.v1.ConversationService/ListConversations`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Connect-Protocol-Version": "1",
          ...(ep.csrfToken
            ? {
                "x-antigravity-csrf-token": ep.csrfToken,
                "x-codeium-csrf-token": ep.csrfToken,
              }
            : {}),
        },
        body: JSON.stringify({ pageSize: 40, includeArchived: false }),
        signal: AbortSignal.timeout(900),
      },
    );
    if (!resp.ok) {
      lsCache = { fetchedAt: now, entries: null };
      return null;
    }
    const payload = (await resp.json()) as {
      conversations?: Array<{
        id?: string;
        metadata?: { projectId?: string };
        annotations?: { title?: string };
        state?: { runState?: string; updateTime?: string };
      }>;
    };
    if (!Array.isArray(payload.conversations)) {
      lsCache = { fetchedAt: now, entries: null };
      return null;
    }
    const entries: LsConversationEntry[] = payload.conversations
      .filter((c) => Boolean(c.id))
      .map((c) => ({
        id: c.id!,
        title: c.annotations?.title?.trim() || undefined,
        projectId: c.metadata?.projectId?.trim() || undefined,
        runState: c.state?.runState || undefined,
        updateTimeMs: c.state?.updateTime ? Date.parse(c.state.updateTime) : undefined,
      }));
    lsCache = { fetchedAt: now, entries };

    if (now - lastMetaPersistAt > 10_000 && entries.length > 0) {
      lastMetaPersistAt = now;
      const metaPath = path.join(dataDir, "conversations_meta.json");
      const existing = readJsonSafeSync<{ map?: Record<string, CachedConvMeta> }>(metaPath, {});
      const map: Record<string, CachedConvMeta> = { ...(existing.map || {}) };
      for (const item of entries) {
        if (item.title) {
          map[item.id] = {
            ...(map[item.id] || {}),
            title: item.title,
            projectId: item.projectId,
            updateTimeMs: item.updateTimeMs,
          };
        }
      }
      atomicWriteJsonSync(metaPath, { map });
    }
    return entries;
  } catch {
    lsCache = { fetchedAt: now, entries: null };
    return null;
  }
}

export async function listCleanTopLevelSessions(
  dataDir: string,
  limit = 25,
  filterWorkspacePath?: string | null,
): Promise<ConversationSummary[]> {
  const brainRoot = getBrainRoot();
  if (!fs.existsSync(brainRoot)) return [];

  const [lsList] = await Promise.all([queryLanguageServerConversations(dataDir)]);
  const lsMap = new Map((lsList || []).map((e) => [e.id, e]));
  const metaCache = readJsonSafeSync<{ map?: Record<string, CachedConvMeta> }>(
    path.join(dataDir, "conversations_meta.json"),
    {},
  ).map || {};
  const recordedMap = new Map(
    listRecordedSessions(dataDir).map((s) => [s.conversationId, s]),
  );

  const candidates: Array<{ id: string; tp: string; mtimeMs: number }> = [];
  for (const ent of fs.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const tp = path.join(brainRoot, ent.name, ".system_generated", "logs", "transcript.jsonl");
    if (!fs.existsSync(tp)) continue;
    try {
      const st = fs.statSync(tp);
      candidates.push({ id: ent.name, tp, mtimeMs: st.mtimeMs });
    } catch {
      // Ignore unreadable transcript
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const filterCanon = filterWorkspacePath ? canonicalizePath(filterWorkspacePath) : null;
  const out: ConversationSummary[] = [];

  for (const item of candidates.slice(0, 120)) {
    const head = isTopLevelTranscript(item.tp);
    if (!head.topLevel) continue;

    const sess = recordedMap.get(item.id);
    const ls = lsMap.get(item.id);
    const cached = metaCache[item.id];
    const ws =
      sess?.workspacePath ||
      cached?.workspacePath ||
      head.workspaceHint ||
      "";
    let wsCanon = "";
    if (ws) {
      try {
        wsCanon = canonicalizePath(ws);
      } catch {
        wsCanon = ws;
      }
    }

    if (filterCanon && wsCanon && wsCanon !== filterCanon) continue;

    const promptTitle = head.firstUserContent
      ? extractTitleFromFirstPrompt(head.firstUserContent, item.id)
      : item.id.slice(0, 8);
    const title =
      ls?.title ||
      sess?.title ||
      cached?.title ||
      promptTitle;
    const updatedMs = Math.max(item.mtimeMs, ls?.updateTimeMs || 0);
    const projectName =
      sess?.projectName ||
      (wsCanon ? path.basename(wsCanon) : undefined) ||
      (ls?.projectId && ls.projectId !== "outside-of-project" ? ls.projectId : undefined);

    out.push({
      conversationId: item.id,
      title,
      promptTitle,
      workspacePath: wsCanon || undefined,
      projectName,
      projectId: sess?.projectId || ls?.projectId,
      updatedAtMs: updatedMs,
      updatedAtIso: new Date(updatedMs).toISOString(),
      model: head.firstModel || undefined,
      isSubagent: false,
      isRunning: ls?.runState === "RUN_STATE_RUNNING",
    });

    if (out.length >= limit) break;
  }

  out.sort((a, b) => {
    if (a.isRunning && !b.isRunning) return -1;
    if (!a.isRunning && b.isRunning) return 1;
    return b.updatedAtMs - a.updatedAtMs;
  });

  return out;
}

function matchSessionByWindowCaption(
  caption: string,
  sessions: ConversationSummary[],
): ConversationSummary | null {
  const { clean, isTruncatedPrefix } = normalizeWindowCaption(caption);
  if (!clean) return null;
  const normQuery = clean.toLowerCase();

  // Pass 1: exact title or promptTitle match
  const exact = sessions.find(
    (s) =>
      s.title.toLowerCase().trim() === normQuery ||
      (s.promptTitle && s.promptTitle.toLowerCase().trim() === normQuery),
  );
  if (exact) return exact;

  // Pass 2: prefix match (Antigravity truncates long window titles at ~25 chars + "...")
  if (isTruncatedPrefix && normQuery.length >= 4) {
    const prefixMatches = sessions.filter((s) => {
      const t = s.title.toLowerCase().trim();
      const pt = (s.promptTitle || "").toLowerCase().trim();
      return t.startsWith(normQuery) || pt.startsWith(normQuery);
    });
    if (prefixMatches.length > 0) {
      prefixMatches.sort((a, b) => {
        if (a.isRunning && !b.isRunning) return -1;
        if (!a.isRunning && b.isRunning) return 1;
        return b.updatedAtMs - a.updatedAtMs;
      });
      return prefixMatches[0]!;
    }
  }

  // Pass 3: short prefix fallback when caption had no ellipsis but window clipped title
  if (normQuery.length >= 8) {
    const loose = sessions.find((s) =>
      s.title.toLowerCase().trim().startsWith(normQuery),
    );
    if (loose) return loose;
  }
  return null;
}

export async function resolveFocusedConversation(
  dataDir: string,
  opts?: {
    pinnedConvId?: string | null;
    followActive?: boolean;
    preferredWorkspacePath?: string | null;
    enableWindowWatcher?: boolean;
  },
): Promise<FocusedSessionResolution> {
  if (opts?.enableWindowWatcher) {
    touchWindowTitleWatcher();
  }

  const recentSessions = await listCleanTopLevelSessions(dataDir, 24);
  const activeTracker = readJsonSafeSync<ActiveSessionInfo | null>(
    path.join(dataDir, "active_session.json"),
    null,
  );
  const brainRoot = getBrainRoot();

  const pinned = opts?.pinnedConvId?.trim();
  const forceFollow = opts?.followActive !== false;

  if (pinned && !forceFollow) {
    const match = recentSessions.find((s) => s.conversationId === pinned);
    const ws =
      match?.workspacePath ||
      resolveWorkspaceForConversation(pinned, dataDir) ||
      opts?.preferredWorkspacePath ||
      null;
    const projectMeta = ws ? resolveProjectIdentity(ws, dataDir) : null;
    return {
      activeConvId: pinned,
      activeConvTitle: match?.title || pinned.slice(0, 8),
      currentSessionConvId: pinned,
      isRunning: Boolean(match?.isRunning),
      workspacePath: projectMeta?.path || ws,
      projectMeta,
      matchSource: "pinned",
      focusedWindowTitle: getFocusedAntigravityTitle(),
      recentSessions,
    };
  }

  // Signal 1: Focused window title (catches clicking ANY idle conversation in the sidebar!)
  const winTitle = getFocusedAntigravityTitle();
  if (winTitle) {
    const winMatch = matchSessionByWindowCaption(winTitle, recentSessions);
    if (winMatch) {
      const ws =
        winMatch.workspacePath ||
        resolveWorkspaceForConversation(winMatch.conversationId, dataDir) ||
        opts?.preferredWorkspacePath ||
        null;
      const projectMeta = ws ? resolveProjectIdentity(ws, dataDir) : null;
      return {
        activeConvId: winMatch.conversationId,
        activeConvTitle: winMatch.title,
        currentSessionConvId: winMatch.conversationId,
        isRunning: Boolean(winMatch.isRunning),
        workspacePath: projectMeta?.path || ws,
        projectMeta,
        matchSource: "window_title",
        focusedWindowTitle: winTitle,
        recentSessions,
      };
    }
  }

  // Signal 2: Actively running top-level conversation
  const runningSess = recentSessions.find((s) => s.isRunning);
  if (runningSess) {
    const ws =
      runningSess.workspacePath ||
      resolveWorkspaceForConversation(runningSess.conversationId, dataDir) ||
      opts?.preferredWorkspacePath ||
      null;
    const projectMeta = ws ? resolveProjectIdentity(ws, dataDir) : null;
    return {
      activeConvId: runningSess.conversationId,
      activeConvTitle: runningSess.title,
      currentSessionConvId: runningSess.conversationId,
      isRunning: true,
      workspacePath: projectMeta?.path || ws,
      projectMeta,
      matchSource: "active_hook",
      focusedWindowTitle: winTitle,
      recentSessions,
    };
  }

  // Signal 3: Compare active_session.json updatedAt vs newest top-level transcript mtime
  const newestTranscript = recentSessions[0] || null;
  const trackerValid =
    Boolean(activeTracker?.conversationId) &&
    fs.existsSync(
      path.join(
        brainRoot,
        activeTracker!.conversationId,
        ".system_generated",
        "logs",
        "transcript.jsonl",
      ),
    );

  if (
    trackerValid &&
    (!newestTranscript || (activeTracker!.updatedAt || 0) >= newestTranscript.updatedAtMs - 1500)
  ) {
    const cid = activeTracker!.conversationId;
    const match = recentSessions.find((s) => s.conversationId === cid);
    const ws =
      activeTracker!.workspacePath ||
      match?.workspacePath ||
      resolveWorkspaceForConversation(cid, dataDir) ||
      opts?.preferredWorkspacePath ||
      null;
    const projectMeta = ws ? resolveProjectIdentity(ws, dataDir) : null;
    return {
      activeConvId: cid,
      activeConvTitle: activeTracker!.title || match?.title || cid.slice(0, 8),
      currentSessionConvId: cid,
      isRunning: Boolean(activeTracker!.isRunning),
      workspacePath: projectMeta?.path || ws,
      projectMeta,
      matchSource: "active_hook",
      focusedWindowTitle: winTitle,
      recentSessions,
    };
  }

  if (newestTranscript) {
    const ws =
      newestTranscript.workspacePath ||
      resolveWorkspaceForConversation(newestTranscript.conversationId, dataDir) ||
      opts?.preferredWorkspacePath ||
      null;
    const projectMeta = ws ? resolveProjectIdentity(ws, dataDir) : null;
    return {
      activeConvId: newestTranscript.conversationId,
      activeConvTitle: newestTranscript.title,
      currentSessionConvId: newestTranscript.conversationId,
      isRunning: Boolean(newestTranscript.isRunning),
      workspacePath: projectMeta?.path || ws,
      projectMeta,
      matchSource: "recent_transcript",
      focusedWindowTitle: winTitle,
      recentSessions,
    };
  }

  const fallbackWs = opts?.preferredWorkspacePath || null;
  const fallbackProj = fallbackWs ? resolveProjectIdentity(fallbackWs, dataDir) : null;
  return {
    activeConvId: "",
    activeConvTitle: "No active session",
    currentSessionConvId: "",
    isRunning: false,
    workspacePath: fallbackProj?.path || fallbackWs,
    projectMeta: fallbackProj,
    matchSource: "none",
    focusedWindowTitle: winTitle,
    recentSessions: [],
  };
}
