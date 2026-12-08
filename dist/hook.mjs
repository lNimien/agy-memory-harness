// agy-memory-harness Lifecycle Hook Runner (bundled zero-dependency ESM)


// src/hooks/hook.ts
import fs7 from "node:fs";
import path7 from "node:path";

// src/core/fs-lock.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
var STALE_LOCK_MS = 1e4;
var LOCK_TIMEOUT_MS = 5e3;
var LOCK_SPIN_MS = 15;
var SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));
function getHomeDir() {
  if (process.platform === "win32") {
    const driveHome = process.env.HOMEDRIVE && process.env.HOMEPATH ? `${process.env.HOMEDRIVE}${process.env.HOMEPATH}` : "";
    return process.env.USERPROFILE || driveHome || process.env.HOME || os.homedir();
  }
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}
function resolveDataDir(cliArg) {
  const candidates = [
    cliArg,
    process.env.MEMORY_HARNESS_DATA_DIR,
    process.env.PLUGIN_DATA,
    process.env.ANTIGRAVITY_PLUGIN_DATA
  ];
  for (const raw of candidates) {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed && !trimmed.includes("${")) {
        const resolved = path.resolve(expandTilde(trimmed));
        fs.mkdirSync(resolved, { recursive: true });
        return resolved;
      }
    }
  }
  const fallback = path.join(
    getHomeDir(),
    ".gemini",
    "antigravity",
    "plugin_data",
    "memory-harness"
  );
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}
function getGeminiConfigDir() {
  if (process.env.GEMINI_HOME?.trim()) {
    return path.join(path.resolve(expandTilde(process.env.GEMINI_HOME.trim())), "config");
  }
  return path.join(getHomeDir(), ".gemini", "config");
}
function getBrainRoot() {
  return path.join(getHomeDir(), ".gemini", "antigravity", "brain");
}
function expandTilde(input) {
  if (input === "~") return getHomeDir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(getHomeDir(), input.slice(2));
  }
  return input;
}
function canonicalizePath(inputPath) {
  const expanded = expandTilde(inputPath.trim());
  let resolved;
  try {
    resolved = fs.existsSync(expanded) ? fs.realpathSync.native(expanded) : path.resolve(expanded);
  } catch {
    resolved = path.resolve(expanded);
  }
  if (process.platform === "win32") {
    if (/^[a-z]:/i.test(resolved)) {
      resolved = resolved[0].toUpperCase() + resolved.slice(1);
    }
    if (resolved.length > 3 && (resolved.endsWith("\\") || resolved.endsWith("/"))) {
      resolved = resolved.replace(/[\\/]+$/, "");
    }
  } else if (resolved.length > 1 && resolved.endsWith("/")) {
    resolved = resolved.slice(0, -1);
  }
  return resolved;
}
function sleepSync(ms) {
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
    }
  }
}
function withLockSync(lockDir, fn) {
  fs.mkdirSync(lockDir, { recursive: true });
  const lockFile = path.join(lockDir, ".harness.lock");
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;
  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockFile, "wx");
      try {
        fs.writeFileSync(fd, `${process.pid}
${Date.now()}
`, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err) {
      const code = err?.code;
      if (code !== "EEXIST") {
        throw err;
      }
      try {
        const stat = fs.statSync(lockFile);
        if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
          fs.rmSync(lockFile, { force: true });
          continue;
        }
      } catch {
        continue;
      }
      sleepSync(LOCK_SPIN_MS);
    }
  }
  if (!acquired) {
    throw new Error(`Timed out waiting for file lock in ${lockDir}`);
  }
  try {
    return fn();
  } finally {
    try {
      fs.rmSync(lockFile, { force: true });
    } catch {
    }
  }
}
function atomicWriteTextSync(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err) {
      const code = err?.code;
      if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
        sleepSync(20);
        continue;
      }
      break;
    }
  }
  try {
    fs.copyFileSync(tmpPath, filePath);
  } finally {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
    }
  }
}
function atomicWriteJsonSync(filePath, data) {
  atomicWriteTextSync(filePath, JSON.stringify(data, null, 2) + "\n");
}
function readJsonSafeSync(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}
function backupDriftedFileSync(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stamp = (/* @__PURE__ */ new Date()).toISOString().replace(/[:.]/g, "-");
    const bakPath = `${filePath}.bak.${stamp}`;
    fs.copyFileSync(filePath, bakPath);
    return bakPath;
  } catch {
    return null;
  }
}
var DEFAULT_SETTINGS = {
  autoJournalEnabled: true,
  reviewEnabled: true,
  reviewInterval: 10,
  keyBranchFilter: true,
  snapshotMaxBytes: 5500,
  inlineBadgeMode: "event",
  directWriteMemory: false,
  gitSyncEnabled: false,
  injectRecentProjectLog: true,
  uiLang: "en",
  uiTheme: "auto",
  translationEndpoint: "",
  translationApiKey: "",
  translationModel: ""
};
function loadSettings(dataDir) {
  const raw = readJsonSafeSync(
    path.join(dataDir, "settings.json"),
    {}
  );
  const merged = { ...DEFAULT_SETTINGS };
  if (typeof raw.autoJournalEnabled === "boolean") merged.autoJournalEnabled = raw.autoJournalEnabled;
  if (typeof raw.reviewEnabled === "boolean") merged.reviewEnabled = raw.reviewEnabled;
  if (typeof raw.reviewInterval === "number" && Number.isFinite(raw.reviewInterval)) {
    merged.reviewInterval = Math.max(1, Math.min(100, Math.trunc(raw.reviewInterval)));
  }
  if (typeof raw.keyBranchFilter === "boolean") merged.keyBranchFilter = raw.keyBranchFilter;
  if (typeof raw.snapshotMaxBytes === "number" && Number.isFinite(raw.snapshotMaxBytes)) {
    merged.snapshotMaxBytes = Math.max(1500, Math.min(24e3, Math.trunc(raw.snapshotMaxBytes)));
  }
  if (raw.inlineBadgeMode === "event" || raw.inlineBadgeMode === "always" || raw.inlineBadgeMode === "off") {
    merged.inlineBadgeMode = raw.inlineBadgeMode;
  }
  if (typeof raw.directWriteMemory === "boolean") merged.directWriteMemory = raw.directWriteMemory;
  if (typeof raw.gitSyncEnabled === "boolean") merged.gitSyncEnabled = raw.gitSyncEnabled;
  if (typeof raw.injectRecentProjectLog === "boolean") merged.injectRecentProjectLog = raw.injectRecentProjectLog;
  if (raw.uiLang === "zh" || raw.uiLang === "en") merged.uiLang = raw.uiLang;
  if (raw.uiTheme === "auto" || raw.uiTheme === "light" || raw.uiTheme === "dark") {
    merged.uiTheme = raw.uiTheme;
  }
  if (typeof raw.translationEndpoint === "string") merged.translationEndpoint = raw.translationEndpoint.trim();
  if (typeof raw.translationApiKey === "string") merged.translationApiKey = raw.translationApiKey.trim();
  if (typeof raw.translationModel === "string") merged.translationModel = raw.translationModel.trim();
  return merged;
}
function loadStateMeta(dataDir) {
  return readJsonSafeSync(path.join(dataDir, "state_meta.json"), {
    globalRevision: 1,
    projectRevisions: {},
    updatedAt: (/* @__PURE__ */ new Date()).toISOString()
  });
}
function bumpStateRevision(dataDir, projectId) {
  return withLockSync(dataDir, () => {
    const meta = loadStateMeta(dataDir);
    meta.globalRevision = (meta.globalRevision || 1) + 1;
    if (projectId) {
      meta.projectRevisions[projectId] = (meta.projectRevisions[projectId] || 1) + 1;
    }
    meta.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
    atomicWriteJsonSync(path.join(dataDir, "state_meta.json"), meta);
    return meta;
  });
}
function todayDateStr(date = /* @__PURE__ */ new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function nowDateTimeStr(date = /* @__PURE__ */ new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${todayDateStr(date)} ${hh}:${mm}`;
}
function nowTimeStr(date = /* @__PURE__ */ new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

// src/core/git-utils.ts
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs2 from "node:fs";
import path2 from "node:path";
function detectGitBranch(cwd, timeoutMs = 800) {
  if (!cwd || !fs2.existsSync(cwd)) return null;
  try {
    const res = spawnSync("git", ["branch", "--show-current"], {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      windowsHide: true
    });
    if (res.status !== 0) return null;
    const branch = (res.stdout || "").trim();
    return branch || null;
  } catch {
    return null;
  }
}
function computeProjectId(workspacePath) {
  const canonical = canonicalizePath(workspacePath);
  const hashInput = process.platform === "win32" ? canonical.toLowerCase() : canonical;
  const hash8 = crypto.createHash("sha256").update(hashInput).digest("hex").slice(0, 8);
  const base = path2.basename(canonical) || "workspace";
  const slug = base.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 32) || "project";
  return {
    id: `${slug}-${hash8}`,
    name: base,
    canonicalPath: canonical
  };
}
function getProjectsIndexPath(dataDir) {
  return path2.join(dataDir, "projects_index.json");
}
function resolveProjectIdentity(workspacePath, dataDir) {
  if (!workspacePath || !workspacePath.trim()) return null;
  const { id, name, canonicalPath } = computeProjectId(workspacePath);
  const indexPath = getProjectsIndexPath(dataDir);
  return withLockSync(dataDir, () => {
    const index = readJsonSafeSync(indexPath, {});
    const projects = index.projects || {};
    const existing = projects[id];
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const wsMemDir = path2.join(canonicalPath, ".agents", "memory");
    const hasWorkspaceMem = fs2.existsSync(path2.join(wsMemDir, "KEY.md")) || fs2.existsSync(path2.join(wsMemDir, "PROJECT_LOG.md"));
    const meta = existing ? {
      ...existing,
      name,
      path: canonicalPath,
      lastSeenAt: now
    } : {
      id,
      name,
      path: canonicalPath,
      storageMode: hasWorkspaceMem ? "workspace" : "central",
      lastSeenAt: now
    };
    projects[id] = meta;
    atomicWriteJsonSync(indexPath, { projects });
    return meta;
  });
}
function getProjectMemoryDir(meta, dataDir) {
  if (meta.storageMode === "workspace") {
    return path2.join(meta.path, ".agents", "memory");
  }
  return path2.join(dataDir, "projects", meta.id);
}
function getProjectMetaById(projectId, dataDir) {
  const raw = readJsonSafeSync(
    getProjectsIndexPath(dataDir),
    {}
  );
  return raw.projects?.[projectId] || null;
}

// src/core/memory-store.ts
import crypto2 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";

// src/core/todo-store.ts
import fs3 from "node:fs";
import path3 from "node:path";
var TIME_RE = /^\[(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\]\s*/;
var ID_RE = /\[id:\s*([0-9a-f]{8})\]/i;
var QUAD_RE = /\[q([1-4])\]/i;
var DUE_RE = /\[due:\s*(\d{4}-\d{2}-\d{2})\]/i;
var STATUS_RE = /\[status:\s*(pending|doing|done|blocked|cancelled)\]/i;
var DONE_RE = /\[done:\s*(\d{4}-\d{2}-\d{2}(?:\s+\d{2}:\d{2})?)\]/i;
var CAT_RE = /\[cat:\s*([^\]]+)\]/i;
var ORIG_TRACK_RE = /\[from:\s*(project|work|life|daily)\]/i;
function stripTodoHeader(raw) {
  const t = raw.trimStart();
  if (!t.startsWith("<!--")) return raw;
  const idx = t.indexOf("-->");
  return idx === -1 ? raw : t.slice(idx + 3).trimStart();
}
function resolveTodoFilePath(track, dataDir, opts) {
  switch (track) {
    case "life":
      return path3.join(dataDir, "global", "TODOS-life.md");
    case "work":
      return path3.join(dataDir, "global", "TODOS-work.md");
    case "todo-archive":
      return path3.join(dataDir, "global", "TODO-archive.md");
    case "daily": {
      const d = opts?.date?.trim() || todayDateStr();
      return path3.join(dataDir, "daily", `${d}.todo.md`);
    }
    case "project": {
      const meta = opts?.projectMeta || (opts?.workspacePath ? resolveProjectIdentity(opts.workspacePath, dataDir) : null);
      if (!meta) {
        return path3.join(dataDir, "global", "TODOS-work.md");
      }
      return path3.join(getProjectMemoryDir(meta, dataDir), "TODOS.md");
    }
  }
}
function parseTodoEntry(rawBlock, track, filePath) {
  const raw = rawBlock.trim();
  if (!raw) return null;
  const nlIdx = raw.indexOf("\n");
  const firstLine = nlIdx === -1 ? raw : raw.slice(0, nlIdx);
  const body = nlIdx === -1 ? "" : raw.slice(nlIdx + 1).trim();
  const timeM = TIME_RE.exec(firstLine);
  const idM = ID_RE.exec(firstLine);
  const quadM = QUAD_RE.exec(firstLine);
  const dueM = DUE_RE.exec(firstLine);
  const statusM = STATUS_RE.exec(firstLine);
  const doneM = DONE_RE.exec(firstLine);
  const catM = CAT_RE.exec(firstLine);
  const origM = ORIG_TRACK_RE.exec(firstLine);
  const text = body || firstLine.replace(/^(\[[^\]]+\]\s*)+/, "").trim();
  if (!text && !idM) return null;
  return {
    id: idM?.[1]?.toLowerCase() || randomHex8(),
    track,
    time: timeM?.[1] || nowDateTimeStr(),
    quadrant: quadM?.[1] ? `q${quadM[1]}` : null,
    due: dueM?.[1] || null,
    status: statusM?.[1] || "pending",
    cat: catM?.[1]?.trim() || null,
    doneAt: doneM?.[1] || null,
    originalTrack: origM?.[1] || null,
    text,
    raw,
    filePath
  };
}
function readTodoFile(filePath, track = "work") {
  if (!fs3.existsSync(filePath)) return [];
  const raw = fs3.readFileSync(filePath, "utf8");
  const stripped = stripTodoHeader(raw).trim();
  if (!stripped) return [];
  const blocks = stripped.split(/\r?\n§\r?\n/).map((b) => b.trim()).filter(Boolean);
  const items = [];
  for (const b of blocks) {
    const parsed = parseTodoEntry(b, track, filePath);
    if (parsed) items.push(parsed);
  }
  return items;
}
function readTodosFromTrack(track, dataDir, opts) {
  const filePath = resolveTodoFilePath(track, dataDir, opts);
  return { filePath, items: readTodoFile(filePath, track) };
}
function listAllTodosForUI(dataDir, opts) {
  const today = todayDateStr();
  const project = opts?.workspacePath || opts?.projectMeta ? readTodosFromTrack("project", dataDir, opts).items : [];
  const work = readTodosFromTrack("work", dataDir).items;
  const life = readTodosFromTrack("life", dataDir).items;
  const daily = readTodosFromTrack("daily", dataDir, { date: today }).items;
  const archive = readTodosFromTrack("todo-archive", dataDir).items;
  const active = [...project, ...work, ...life, ...daily].filter(
    (t) => t.status === "pending" || t.status === "doing" || t.status === "blocked"
  );
  const dueTodayCount = active.filter((t) => t.due && t.due <= today).length;
  return { project, work, life, daily, archive, dueTodayCount };
}

// src/core/memory-store.ts
var ENTRY_DELIMITER = "\n\xA7\n";
var MEMORY_FILE_HEADER = "<!-- Memory Harness Structured Track (entries separated by \xA7 on its own line; edit via UI or preserve \xA7 delimiters) -->\n\n";
var ID_PREFIX_RE = /^\[id:([0-9a-f]{8})\]\s*/i;
var DATE_PREFIX_RE = /^\[(\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}:\d{2}(?::\d{2})?)\]\s*/;
var GIT_TAG_RE = /^\[git\s+([^\]]+)\]\s*/i;
var BRANCH_TAG_RE = /^\[branch:([^\]]*)\]\s*/i;
var PROJECT_TAG_RE = /^\[proj:([^\]]+)\]\s*/i;
var SUMMARY_TAG_RE = /^\[summary:([^\]]*)\]\s*/i;
function shortIdFromText(text) {
  return crypto2.createHash("sha256").update(text).digest("hex").slice(0, 8);
}
function randomHex8() {
  return crypto2.randomBytes(4).toString("hex");
}
function stripLeadingHtmlComment(raw) {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith("<!--")) return raw;
  const endIdx = trimmed.indexOf("-->");
  if (endIdx === -1) return raw;
  return trimmed.slice(endIdx + 3).trimStart();
}
function parseSingleEntry(rawBlock) {
  const raw = rawBlock.trim();
  if (!raw) return null;
  let rest = raw;
  let id = "";
  let date = null;
  const gitBranches = [];
  let projectLabel = null;
  let branches = null;
  let summary = null;
  const idMatch = ID_PREFIX_RE.exec(rest);
  if (idMatch) {
    id = idMatch[1].toLowerCase();
    rest = rest.slice(idMatch[0].length);
  }
  const dateMatch = DATE_PREFIX_RE.exec(rest);
  if (dateMatch) {
    date = dateMatch[1];
    rest = rest.slice(dateMatch[0].length);
  }
  for (let i = 0; i < 8; i++) {
    let consumed = false;
    const gitMatch = GIT_TAG_RE.exec(rest);
    if (gitMatch) {
      gitBranches.push(gitMatch[1].trim());
      rest = rest.slice(gitMatch[0].length);
      consumed = true;
      continue;
    }
    const brMatch = BRANCH_TAG_RE.exec(rest);
    if (brMatch) {
      const list = brMatch[1].split(",").map((s) => s.trim()).filter(Boolean);
      branches = list.length > 0 ? list : null;
      rest = rest.slice(brMatch[0].length);
      consumed = true;
      continue;
    }
    const projMatch = PROJECT_TAG_RE.exec(rest);
    if (projMatch) {
      projectLabel = projMatch[1].trim() || null;
      rest = rest.slice(projMatch[0].length);
      consumed = true;
      continue;
    }
    const sumMatch = SUMMARY_TAG_RE.exec(rest);
    if (sumMatch) {
      summary = sumMatch[1].trim() || null;
      rest = rest.slice(sumMatch[0].length);
      consumed = true;
      continue;
    }
    if (!consumed) break;
  }
  const body = rest.trim();
  if (!id) {
    id = shortIdFromText(body || raw);
  }
  return {
    id,
    date,
    gitBranches,
    projectLabel,
    branches,
    summary,
    body,
    raw
  };
}
function serializeEntry(entry) {
  const tags = [`[id:${entry.id}]`];
  if (entry.date) tags.push(`[${entry.date}]`);
  if (entry.gitBranches && entry.gitBranches.length > 0) {
    for (const gb of entry.gitBranches) {
      if (gb.trim()) tags.push(`[git ${gb.trim()}]`);
    }
  }
  if (entry.projectLabel && entry.projectLabel.trim()) {
    tags.push(`[proj:${entry.projectLabel.trim()}]`);
  }
  if (entry.branches && entry.branches.length > 0) {
    tags.push(`[branch:${entry.branches.join(",")}]`);
  }
  if (entry.summary && entry.summary.trim()) {
    const cleanSum = entry.summary.replace(/[\r\n\]]+/g, " ").trim().slice(0, 140);
    if (cleanSum) tags.push(`[summary:${cleanSum}]`);
  }
  const cleanBody = entry.body.trim();
  return `${tags.join(" ")} ${cleanBody}`.trim();
}
function parseMemoryText(rawText) {
  const body = stripLeadingHtmlComment(rawText).trim();
  if (!body) return [];
  const blocks = body.split(/\r?\n§\r?\n/).map((b) => b.trim()).filter(Boolean);
  const out = [];
  for (const blk of blocks) {
    const parsed = parseSingleEntry(blk);
    if (parsed && (parsed.body || parsed.summary)) {
      out.push(parsed);
    }
  }
  return out;
}
function serializeMemoryEntries(entries, withHeader = true) {
  if (entries.length === 0) {
    return withHeader ? MEMORY_FILE_HEADER : "";
  }
  const joined = entries.map((e) => e.raw.trim()).join(ENTRY_DELIMITER) + "\n";
  return withHeader ? `${MEMORY_FILE_HEADER}${joined}` : joined;
}
function autoSummary(entry, maxLen = 90) {
  if (entry.summary) return entry.summary;
  const firstLine = entry.body.split(/\r?\n/)[0]?.trim() || entry.body;
  return firstLine.length <= maxLen ? firstLine : firstLine.slice(0, maxLen - 1) + "\u2026";
}
function computeBigramJaccard(a, b) {
  const tokenize = (input) => {
    const norm = input.toLowerCase().replace(/\s+/g, " ").trim();
    const tokens = /* @__PURE__ */ new Set();
    const asciiWords = norm.match(/[a-z0-9_.-]{2,}/g) || [];
    for (const w of asciiWords) tokens.add(w);
    const cjk = norm.replace(/[^\u4e00-\u9fa5]/g, "");
    for (let i = 0; i < cjk.length - 1; i++) {
      tokens.add(cjk.slice(i, i + 2));
    }
    if (cjk.length === 1) tokens.add(cjk);
    if (tokens.size === 0 && norm.length > 0) {
      for (let i = 0; i < Math.max(1, norm.length - 1); i++) {
        tokens.add(norm.slice(i, i + 2));
      }
    }
    return tokens;
  };
  const sa = tokenize(a);
  const sb = tokenize(b);
  if (sa.size === 0 && sb.size === 0) return 1;
  if (sa.size === 0 || sb.size === 0) return 0;
  let inter = 0;
  for (const t of sa) {
    if (sb.has(t)) inter++;
  }
  return inter / (sa.size + sb.size - inter);
}
function resolveTrackFilePath(track, dataDir, opts) {
  const globalDir = path4.join(dataDir, "global");
  switch (track) {
    case "user":
      return path4.join(globalDir, "USER.md");
    case "user-archive":
      return path4.join(globalDir, "USER-archive.md");
    case "memory":
      return path4.join(globalDir, "MEMORY.md");
    case "memory-archive":
      return path4.join(globalDir, "MEMORY-archive.md");
    case "daily": {
      const d = opts?.date?.trim() || todayDateStr();
      return path4.join(dataDir, "daily", `${d}.md`);
    }
    case "todo-archive":
      return path4.join(globalDir, "TODO-archive.md");
    case "key":
    case "key-archive":
    case "project": {
      const meta = opts?.projectMeta || (opts?.workspacePath ? resolveProjectIdentity(opts.workspacePath, dataDir) : null);
      if (!meta) {
        throw new Error(`Track '${track}' requires a valid workspacePath or projectId`);
      }
      const pDir = getProjectMemoryDir(meta, dataDir);
      if (track === "key") return path4.join(pDir, "KEY.md");
      if (track === "key-archive") return path4.join(pDir, "KEY-archive.md");
      return path4.join(pDir, "PROJECT_LOG.md");
    }
  }
}
function readTrackEntries(track, dataDir, opts) {
  const filePath = resolveTrackFilePath(track, dataDir, opts);
  if (!fs4.existsSync(filePath)) {
    return { filePath, entries: [], raw: "" };
  }
  const raw = fs4.readFileSync(filePath, "utf8");
  return { filePath, entries: parseMemoryText(raw), raw };
}
function assertNoDriftBeforeRewrite(filePath, raw, parsed) {
  const stripped = stripLeadingHtmlComment(raw).trim();
  if (!stripped) return;
  if (parsed.length === 0) {
    const bak = backupDriftedFileSync(filePath);
    throw new Error(
      `Drift guard refused rewrite of ${filePath} (unparseable non-empty file${bak ? `; backed up to ${bak}` : ""})`
    );
  }
}
function stripModelTags(content) {
  return content.replace(/^(?:\[id:[0-9a-f]{8}\]\s*)+/i, "").replace(/^(?:\[\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\]\s*)+/, "").replace(/^(?:\[git\s+[^\]]+\]\s*)+/gi, "").trim();
}
function addTrackEntry(track, dataDir, input) {
  const meta = input.projectMeta || (input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null);
  const filePath = resolveTrackFilePath(track, dataDir, {
    workspacePath: input.workspacePath,
    projectMeta: meta,
    date: input.date
  });
  const lockDir = path4.dirname(filePath);
  return withLockSync(lockDir, () => {
    const raw = fs4.existsSync(filePath) ? fs4.readFileSync(filePath, "utf8") : "";
    const existing = parseMemoryText(raw);
    const cleanBody = stripModelTags(input.content);
    if (!cleanBody) {
      throw new Error("Memory content cannot be empty");
    }
    if (!input.skipDedup && (track === "user" || track === "memory" || track === "key")) {
      const dup = existing.find((e) => computeBigramJaccard(e.body, cleanBody) >= 0.82);
      if (dup) {
        return { ok: true, entry: dup, deduplicated: true, filePath };
      }
    }
    const id = input.preserveId || randomHex8();
    let stamp = input.preserveDate || todayDateStr();
    if (!input.preserveDate) {
      if (track === "project") stamp = nowDateTimeStr();
      else if (track === "daily") stamp = nowTimeStr();
    }
    const gitBranch = input.gitBranch !== void 0 ? input.gitBranch : input.workspacePath ? detectGitBranch(input.workspacePath) : meta?.path ? detectGitBranch(meta.path) : null;
    const rawEntry = serializeEntry({
      id,
      date: stamp,
      gitBranches: (track === "project" || track === "daily") && gitBranch ? [gitBranch] : void 0,
      projectLabel: track === "daily" && meta ? meta.name : void 0,
      branches: track === "key" ? input.branches || null : void 0,
      summary: input.summary || null,
      body: cleanBody
    });
    const parsedNew = parseSingleEntry(rawEntry);
    if (raw.trim() && existing.length === 0) {
      assertNoDriftBeforeRewrite(filePath, raw, existing);
    }
    const nextEntries = [...existing, parsedNew];
    atomicWriteTextSync(filePath, serializeMemoryEntries(nextEntries, true));
    if (track === "user" || track === "memory" || track === "key") {
      bumpStateRevision(dataDir, meta?.id);
    }
    return { ok: true, entry: parsedNew, deduplicated: false, filePath };
  });
}
function getSuggestionsPath(dataDir) {
  return path4.join(dataDir, "suggestions.json");
}
function listSuggestions(dataDir, filter) {
  const data = readJsonSafeSync(getSuggestionsPath(dataDir), {});
  let items = Array.isArray(data.items) ? data.items : [];
  if (filter?.kind) items = items.filter((i) => i.kind === filter.kind);
  if (filter?.projectId) {
    items = items.filter((i) => !i.projectId || i.projectId === filter.projectId);
  }
  return [...items].sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return (b.updatedAt || "").localeCompare(a.updatedAt || "");
  });
}
function getSessionStatePath(dataDir, conversationId) {
  const safe = conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return path4.join(dataDir, "sessions", `${safe}.json`);
}
function loadSessionState(dataDir, conversationId) {
  if (!conversationId) return null;
  return readJsonSafeSync(
    getSessionStatePath(dataDir, conversationId),
    null
  );
}
function saveSessionState(dataDir, state) {
  atomicWriteJsonSync(getSessionStatePath(dataDir, state.conversationId), state);
}
function formatEntryForContext(entry, compact) {
  const branchTag = entry.branches ? `[branch:${entry.branches.join(",")}] ` : "";
  if (compact && (entry.summary || entry.body.length > 220)) {
    return `- [${entry.id}] ${branchTag}${autoSummary(entry, 120)} *(use \`memory\` tool \`get\`/\`list\` for full details)*`;
  }
  const singleLine = entry.body.replace(/\s*\r?\n\s*/g, " / ").trim();
  return `- [${entry.id}] ${branchTag}${singleLine}`;
}
function buildSessionSnapshot(conversationId, workspacePath, dataDir) {
  const settings = loadSettings(dataDir);
  const stateMeta = loadStateMeta(dataDir);
  const projectMeta = workspacePath ? resolveProjectIdentity(workspacePath, dataDir) : null;
  const branch = projectMeta ? detectGitBranch(projectMeta.path) : null;
  const userEntries = readTrackEntries("user", dataDir).entries;
  const memEntries = readTrackEntries("memory", dataDir).entries;
  const allKeyEntries = projectMeta ? readTrackEntries("key", dataDir, { projectMeta }).entries : [];
  const keyEntries = settings.keyBranchFilter && branch ? allKeyEntries.filter((e) => !e.branches || e.branches.includes(branch)) : allKeyEntries;
  const injectedIds = [];
  const sections = [];
  sections.push(
    `[Memory Harness Context]
Project: ${projectMeta ? `${projectMeta.name} (${projectMeta.path})` : "(no workspace)"} | Git Branch: ${branch || "(none/detached)"}`
  );
  const appendSection = (title, items, compact) => {
    if (items.length === 0) return;
    const lines = [title];
    for (const item of items) {
      lines.push(formatEntryForContext(item, compact));
      injectedIds.push(item.id);
    }
    sections.push(lines.join("\n"));
  };
  appendSection("### Developer Profile (USER.md - Global Preferences)", userEntries, false);
  appendSection("### Global Shared Knowledge (MEMORY.md - Applies Across All Projects)", memEntries, memEntries.length > 10);
  if (projectMeta) {
    appendSection(
      `### Project-Isolated Key Memory (${projectMeta.name}${branch ? ` \xB7 branch: ${branch}` : ""} \xB7 Never Bleeds to Other Repos)`,
      keyEntries,
      keyEntries.length > 12
    );
  }
  if (settings.injectRecentProjectLog && projectMeta) {
    const recentLogs = readTrackEntries("project", dataDir, { projectMeta }).entries.slice(-3).reverse();
    if (recentLogs.length > 0) {
      sections.push(
        [
          `### Recent Project Progress (${projectMeta.name} Auto-Journal)`,
          ...recentLogs.map((l) => `- [${l.date || "recent"}] ${autoSummary(l, 120)}`)
        ].join("\n")
      );
    }
    const openTodos = readTodosFromTrack("project", dataDir, { projectMeta }).items.filter((t) => t.status === "pending" || t.status === "doing" || t.status === "blocked").slice(0, 5);
    if (openTodos.length > 0) {
      sections.push(
        [
          `### Active Project Todos (${openTodos.length})`,
          ...openTodos.map((t) => `- [${t.id}${t.quadrant ? ` ${t.quadrant}` : ""}] ${t.text.slice(0, 100)}`)
        ].join("\n")
      );
    }
  }
  const disciplineSection = [
    "### Memory & Scope Isolation Discipline",
    '- Recall first: query `memory(action="list", target="project"|"daily"|"key")` before guessing project conventions or prior work; check `dtodo(action="list")` at task boundaries.',
    "- End-of-turn journal & classification (`memory` tool):",
    '  - When a turn finishes meaningful coding, investigation, or decisions, log a concise 1-2 line summary via `memory(action="add", target="project")` (and `daily` for cross-project wrap-ups) or let the Stop hook auto-capture a concise fallback.',
    "  - `user`: Developer personal habits, communication preferences, editor/workflow choices.",
    "  - `memory`: Global cross-project universal facts & machine environment knowledge (OS, runtimes, global CLI rules).",
    '  - `key`: Strictly THIS project\'s architecture, ports, commands, constraints, and git-branch rules (project-isolated, never mix into global); propose durable insights via `memory(action="propose")`.',
    '  - `skill_manage`: Propose `targetScope="project"` (`.agents/skills`) for repo-specific workflows vs `targetScope="global"` for universal engineering workflows.'
  ].join("\n");
  sections.push(disciplineSection);
  let text = sections.join("\n\n");
  if (Buffer.byteLength(text, "utf8") > settings.snapshotMaxBytes) {
    const compactSections = [sections[0]];
    const pushCompact = (title, items) => {
      if (items.length === 0) return;
      compactSections.push(
        [title, ...items.map((item) => formatEntryForContext(item, true))].join("\n")
      );
    };
    pushCompact("### Developer Profile (USER.md)", userEntries);
    pushCompact("### Global Shared Knowledge (MEMORY.md)", memEntries);
    if (projectMeta) pushCompact(`### Project-Isolated Key Memory (${projectMeta.name})`, keyEntries);
    compactSections.push(disciplineSection);
    text = compactSections.join("\n\n");
    if (Buffer.byteLength(text, "utf8") > settings.snapshotMaxBytes) {
      text = text.slice(0, settings.snapshotMaxBytes - 48) + "\n...[truncated; use `memory` tool to query]";
    }
  }
  const prev = loadSessionState(dataDir, conversationId);
  const state = {
    conversationId,
    workspacePath: projectMeta?.path || workspacePath || "",
    projectId: projectMeta?.id || "",
    projectName: projectMeta?.name || "",
    snapshotRevision: stateMeta.globalRevision,
    snapshotBranch: branch,
    injectedEntryIds: Array.from(new Set(injectedIds)),
    lastHookDeltaRevision: stateMeta.globalRevision,
    lastBranchNotified: branch,
    turnsSinceReview: prev?.turnsSinceReview ?? 0,
    lastTurnReviewedAtStep: prev?.lastTurnReviewedAtStep ?? -1,
    lastJournaledTurnIdx: prev?.lastJournaledTurnIdx ?? -1,
    lastInlineBadgeStep: prev?.lastInlineBadgeStep ?? -1,
    readSkills: prev?.readSkills ?? [],
    updatedAt: Date.now()
  };
  saveSessionState(dataDir, state);
  return { text, state };
}
function collectNewEntriesDelta(session, dataDir, extraNotices = []) {
  const settings = loadSettings(dataDir);
  const stateMeta = loadStateMeta(dataDir);
  const projectMeta = session.projectId ? getProjectMetaById(session.projectId, dataDir) : session.workspacePath ? resolveProjectIdentity(session.workspacePath, dataDir) : null;
  const currentBranch = projectMeta ? detectGitBranch(projectMeta.path) : null;
  const branchChanged = Boolean(projectMeta) && currentBranch !== session.lastBranchNotified;
  const revChanged = stateMeta.globalRevision > session.lastHookDeltaRevision;
  const deltaLines = [];
  const injectedSet = new Set(session.injectedEntryIds || []);
  if (revChanged || branchChanged) {
    if (branchChanged) {
      deltaLines.push(
        `Git branch switched: ${session.lastBranchNotified || "(none)"} -> ${currentBranch || "(none)"}.`
      );
    }
    const candidates = [];
    for (const e of readTrackEntries("user", dataDir).entries) {
      if (!injectedSet.has(e.id)) candidates.push({ label: "USER", entry: e });
    }
    for (const e of readTrackEntries("memory", dataDir).entries) {
      if (!injectedSet.has(e.id)) candidates.push({ label: "MEMORY", entry: e });
    }
    if (projectMeta) {
      const allKey = readTrackEntries("key", dataDir, { projectMeta }).entries;
      const visibleKey = settings.keyBranchFilter && currentBranch ? allKey.filter((e) => !e.branches || e.branches.includes(currentBranch)) : allKey;
      for (const e of visibleKey) {
        if (!injectedSet.has(e.id)) candidates.push({ label: "KEY", entry: e });
      }
    }
    if (candidates.length > 0) {
      deltaLines.push("Newly approved/visible memories:");
      for (const c of candidates) {
        deltaLines.push(`- [${c.label}:${c.entry.id}] ${autoSummary(c.entry, 160)}`);
        injectedSet.add(c.entry.id);
      }
    }
  }
  for (const notice of extraNotices) {
    if (notice.trim()) deltaLines.push(notice.trim());
  }
  if (settings.reviewEnabled && session.turnsSinceReview >= settings.reviewInterval) {
    deltaLines.push(
      `[Memory Review Due] ${session.turnsSinceReview} user turns completed since last review. Silently evaluate if any durable global preferences/facts (memory(action="propose", target="user"|"memory"|"key")) or reusable workflows (skill_manage(action="create")) emerged, then call memory(action="review_status", subAction="complete").`
    );
  }
  const updatedSession = {
    ...session,
    injectedEntryIds: Array.from(injectedSet),
    lastHookDeltaRevision: stateMeta.globalRevision,
    lastBranchNotified: currentBranch,
    updatedAt: Date.now()
  };
  if (deltaLines.length === 0) {
    if (revChanged || branchChanged) {
      saveSessionState(dataDir, updatedSession);
    }
    return { deltaText: null, updatedSession };
  }
  saveSessionState(dataDir, updatedSession);
  return {
    deltaText: `[Memory Harness Delta]
${deltaLines.join("\n")}`,
    updatedSession
  };
}

// src/core/skill-manager.ts
import fs5 from "node:fs";
import path5 from "node:path";
var MAX_SKILL_TEXT_BYTES = 512 * 1024;
function unquote(val) {
  if (val.length >= 2 && (val.startsWith('"') && val.endsWith('"') || val.startsWith("'") && val.endsWith("'"))) {
    return val.slice(1, -1);
  }
  return val;
}
function parseSkillFrontmatter(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields = {};
  const lines = m[1].split("\n");
  for (let i = 0; i < lines.length; i++) {
    const cleanLine = lines[i].replace(/\r+$/, "");
    const field = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(cleanLine);
    if (!field) continue;
    const key = field[1];
    let rawVal = field[2].trim();
    if (rawVal === ">-" || rawVal === ">" || rawVal === "|" || rawVal === "|-") {
      const folded = [];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1].replace(/\r+$/, "");
        if (/^\s+/.test(nextLine)) {
          folded.push(nextLine.trim());
          i++;
        } else if (nextLine.trim() === "") {
          i++;
        } else {
          break;
        }
      }
      fields[key] = folded.join(" ").trim();
      continue;
    }
    const quoted = rawVal.startsWith('"') && rawVal.endsWith('"') || rawVal.startsWith("'") && rawVal.endsWith("'");
    fields[key] = quoted ? unquote(rawVal) : rawVal;
  }
  if (!fields.name || !fields.description) return null;
  return { name: fields.name, description: fields.description, body: m[2] || "" };
}
function getSkillRoots(dataDir, workspacePath) {
  const geminiConfig = getGeminiConfigDir();
  const home = getHomeDir();
  return {
    pendingDir: path5.join(dataDir, "pending-skills"),
    projectActiveDir: workspacePath ? path5.join(workspacePath, ".agents", "skills") : null,
    projectDisabledDir: workspacePath ? path5.join(workspacePath, ".agents", ".skills-disabled") : null,
    globalActiveDir: path5.join(geminiConfig, "skills"),
    globalDisabledDir: path5.join(geminiConfig, ".skills-disabled"),
    pluginsRoot: path5.join(geminiConfig, "plugins"),
    builtinPluginsRoot: path5.join(home, ".gemini", "antigravity", "builtin", "plugins"),
    builtinSkillsRoot: path5.join(home, ".gemini", "antigravity", "builtin", "skills")
  };
}
function scanSkillDir(dir, scope, enabled, editable, migratable, pluginName) {
  if (!dir || !fs5.existsSync(dir)) return [];
  const out = [];
  let entries = [];
  try {
    entries = fs5.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of entries) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    const skillDir = path5.join(dir, ent.name);
    const skillFile = path5.join(skillDir, "SKILL.md");
    if (!fs5.existsSync(skillFile)) continue;
    try {
      const content = fs5.readFileSync(skillFile, "utf8");
      const parsed = parseSkillFrontmatter(content);
      const name = parsed?.name || ent.name;
      const meta = scope === "pending" ? readJsonSafeSync(path5.join(skillDir, ".harness-meta.json"), {}) : {};
      out.push({
        name,
        description: parsed?.description || "(no description)",
        scope,
        enabled,
        editable,
        migratable,
        pluginName,
        dirPath: skillDir,
        skillFile,
        targetScope: meta.targetScope,
        projectPath: meta.projectPath,
        reason: meta.reason,
        createdAt: meta.createdAt
      });
    } catch {
    }
  }
  return out;
}
function listAllSkills(dataDir, workspacePath) {
  const roots = getSkillRoots(dataDir, workspacePath);
  const all = [];
  all.push(...scanSkillDir(roots.pendingDir, "pending", false, true, false));
  all.push(...scanSkillDir(roots.projectActiveDir, "project", true, true, true));
  all.push(...scanSkillDir(roots.projectDisabledDir, "project", false, true, true));
  all.push(...scanSkillDir(roots.globalActiveDir, "global", true, true, true));
  all.push(...scanSkillDir(roots.globalDisabledDir, "global", false, true, true));
  const cfg = readJsonSafeSync(
    path5.join(getGeminiConfigDir(), "config.json"),
    null
  );
  const disabledPlugins = /* @__PURE__ */ new Set();
  if (cfg?.plugins && typeof cfg.plugins === "object") {
    for (const [k, v] of Object.entries(cfg.plugins)) {
      if (v && v.enabled === false) disabledPlugins.add(k);
    }
  }
  if (fs5.existsSync(roots.pluginsRoot)) {
    try {
      for (const pd of fs5.readdirSync(roots.pluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory() && !pd.isSymbolicLink()) continue;
        if (disabledPlugins.has(pd.name)) continue;
        all.push(
          ...scanSkillDir(
            path5.join(roots.pluginsRoot, pd.name, "skills"),
            "plugin",
            true,
            false,
            false,
            pd.name
          )
        );
      }
    } catch {
    }
  }
  all.push(...scanSkillDir(roots.builtinSkillsRoot, "builtin", true, false, false, "builtin"));
  if (fs5.existsSync(roots.builtinPluginsRoot)) {
    try {
      for (const pd of fs5.readdirSync(roots.builtinPluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory()) continue;
        all.push(
          ...scanSkillDir(
            path5.join(roots.builtinPluginsRoot, pd.name, "skills"),
            "builtin",
            true,
            false,
            false,
            pd.name
          )
        );
      }
    } catch {
    }
  }
  return all;
}

// src/trace/trajectory.ts
import fs6 from "node:fs";
import path6 from "node:path";

// src/core/session-follower.ts
var USER_REQ_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/;
function extractUserRequestText(raw) {
  const m = USER_REQ_RE.exec(raw);
  const text = m ? m[1] : raw;
  return text.replace(/@\[[^\]]+\]\s*/g, "").trim();
}
function extractTitleFromFirstPrompt(raw, fallbackId) {
  const cleaned = extractUserRequestText(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return fallbackId.slice(0, 8);
  return cleaned.length > 52 ? cleaned.slice(0, 51) + "\u2026" : cleaned;
}

// src/trace/trajectory.ts
function appendHookTiming(dataDir, rec) {
  const safeCid = rec.conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const file = path6.join(dataDir, "timings", `${safeCid}.jsonl`);
  fs6.mkdirSync(path6.dirname(file), { recursive: true });
  fs6.appendFileSync(file, JSON.stringify(rec) + "\n", "utf8");
}

// src/hooks/hook.ts
function extractEditedFilesFromArgs(toolName, args) {
  if (!args) return [];
  const clean = (v) => typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1") : "";
  if (toolName === "write_file" || toolName === "edit_file") {
    const p = clean(args.Path || args.TargetFile);
    return p ? [path7.basename(p)] : [];
  }
  if (toolName.includes("apply_edits") && Array.isArray(args.edits)) {
    return args.edits.map((e) => clean(e?.path)).filter(Boolean).map((p) => path7.basename(p));
  }
  return [];
}
function updateActiveSessionTracker(dataDir, payload, session, isRunning) {
  const convId = payload.conversationId?.trim();
  const activeFile = path7.join(dataDir, "active_session.json");
  const prev = readJsonSafeSync(activeFile, null);
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || prev?.lsAddress;
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || prev?.csrfToken;
  if (!convId) {
    if (lsAddress || csrfToken) {
      atomicWriteJsonSync(activeFile, {
        ...prev || {
          conversationId: "",
          workspacePath: "",
          projectId: "",
          projectName: "",
          isRunning: false,
          updatedAt: Date.now()
        },
        lsAddress,
        csrfToken,
        updatedAt: Date.now()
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
        updatedAt: Date.now()
      });
    }
    return;
  }
  const ws = payload.workspacePaths?.[0] || payload.cwd || session?.workspacePath || prev?.workspacePath || "";
  const derivedTitle = session?.title || (prev?.conversationId === convId ? prev.title : "") || (payload.lastUserInput ? extractTitleFromFirstPrompt(payload.lastUserInput, convId) : "");
  if (session && derivedTitle && session.title !== derivedTitle) {
    session.title = derivedTitle;
    saveSessionState(dataDir, session);
  }
  const info = {
    conversationId: convId,
    workspacePath: ws,
    projectId: session?.projectId || prev?.projectId || "",
    projectName: session?.projectName || (ws ? path7.basename(ws) : prev?.projectName || ""),
    title: derivedTitle || void 0,
    isRunning,
    lsAddress,
    csrfToken,
    updatedAt: Date.now()
  };
  atomicWriteJsonSync(activeFile, info);
}
var MAX_STDIN_BYTES = 512 * 1024;
async function readStdin(timeoutMs = 1200) {
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const tryParseComplete = (buf) => {
      for (let i = buf.length - 1; i >= 0; i--) {
        const b = buf[i];
        if (b === 32 || b === 9 || b === 10 || b === 13) continue;
        if (b !== 125) return false;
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
      process.stdin.on("error", () => {
      });
      process.stdin.pause();
      if (typeof process.stdin.unref === "function") {
        process.stdin.unref();
      }
      resolve(Buffer.concat(chunks).toString("utf8"));
    };
    const onData = (chunk) => {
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
function writeAndExit(obj) {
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
function resolveTranscriptPath(payload, convId) {
  if (payload.transcriptPath?.trim()) {
    const tp = path7.resolve(payload.transcriptPath.trim());
    if (path7.basename(tp) === "transcript_full.jsonl") {
      const compact = path7.join(path7.dirname(tp), "transcript.jsonl");
      if (fs7.existsSync(compact)) return compact;
    }
    return tp;
  }
  return path7.join(getBrainRoot(), convId, ".system_generated", "logs", "transcript.jsonl");
}
function readTranscriptRows(transcriptPath) {
  if (!fs7.existsSync(transcriptPath)) return [];
  try {
    const lines = fs7.readFileSync(transcriptPath, "utf8").split(/\r?\n/).filter(Boolean);
    const rows = [];
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === "object") rows.push(obj);
      } catch {
      }
    }
    return rows;
  } catch {
    return [];
  }
}
function findNewModelStep(rows, prevMaxStep, prevLineCount) {
  if (prevLineCount >= 0 && rows.length > prevLineCount) {
    for (let i = rows.length - 1; i >= prevLineCount; i--) {
      const r = rows[i];
      if ("output_tokens" in r || "input_tokens" in r) return r;
    }
  }
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const idx = typeof r.step_index === "number" ? r.step_index : -1;
    if (idx > prevMaxStep && ("output_tokens" in r || "input_tokens" in r)) return r;
  }
  return null;
}
function ensureSession(payload, dataDir) {
  const convId = payload.conversationId?.trim();
  if (!convId) return null;
  const existing = loadSessionState(dataDir, convId);
  const ws = payload.workspacePaths?.[0] || payload.cwd || existing?.workspacePath || "";
  if (existing && (!ws || existing.workspacePath === ws)) return existing;
  const { state } = buildSessionSnapshot(convId, ws, dataDir);
  return state;
}
function isTranscriptSubagent(transcriptPath) {
  if (!transcriptPath || !fs7.existsSync(transcriptPath)) return false;
  let fd = null;
  try {
    fd = fs7.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(65536);
    const bytesRead = fs7.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.subarray(0, bytesRead).toString("utf8");
    const firstUserLine = head.split(/\r?\n/).find((l) => l.includes('"USER_INPUT"') || l.includes('"type":"USER_INPUT"'));
    if (!firstUserLine) return false;
    return !firstUserLine.includes("<USER_REQUEST>") && !firstUserLine.includes("<CONTEXT_SUMMARY>");
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try {
        fs7.closeSync(fd);
      } catch {
      }
    }
  }
}
async function handleHookPayload(payload, dataDirArg) {
  const dataDir = resolveDataDir(dataDirArg);
  const event = payload.hookEventName || "";
  const convId = payload.conversationId?.trim() || "";
  const ws = payload.workspacePaths?.[0] || payload.cwd || "";
  if (event === "SessionStart") {
    if (!convId && !ws) return {};
    const { text, state } = buildSessionSnapshot(convId || `anon-${Date.now()}`, ws, dataDir);
    updateActiveSessionTracker(dataDir, payload, state, true);
    return {
      injectSteps: [{ systemMessage: { systemMessage: text } }]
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
      const invFile = path7.join(dataDir, "active_invocations.json");
      const invMap = readJsonSafeSync(invFile, {});
      invMap[convId] = {
        tPre: Date.now(),
        prevMaxStep: prevMax,
        prevLineCount: rows.length,
        transcriptPath: tp,
        modelName: payload.modelName
      };
      atomicWriteJsonSync(invFile, invMap);
      const session = ensureSession(payload, dataDir);
      updateActiveSessionTracker(dataDir, payload, session, true);
      if (session) {
        const { deltaText } = collectNewEntriesDelta(session, dataDir, []);
        if (deltaText) {
          return {
            injectSteps: [{ systemMessage: { systemMessage: deltaText } }],
            terminationBehavior: ""
          };
        }
      }
    }
    return {};
  }
  if (event === "PostInvocation") {
    if (!convId) return {};
    const invFile = path7.join(dataDir, "active_invocations.json");
    const invMap = readJsonSafeSync(invFile, {});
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
    let step = null;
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
      Boolean(step && Array.isArray(step.tool_calls) && step.tool_calls.length > 0)
    );
    if (step && typeof step.step_index === "number") {
      appendHookTiming(dataDir, {
        kind: "model",
        conversationId: convId,
        stepIndex: step.step_index,
        durationMs,
        timestampMs: tPost
      });
      const hasTools = Array.isArray(step.tool_calls) && step.tool_calls.length > 0;
      const settings = loadSettings(dataDir);
      const session = sessionForTracker;
      if (session && !hasTools && settings.inlineBadgeMode !== "off" && session.lastInlineBadgeStep !== step.step_index) {
        const pendingMem = listSuggestions(dataDir, { projectId: session.projectId }).length;
        const pendingSkills = listAllSkills(dataDir, session.workspacePath).filter(
          (s) => s.scope === "pending"
        ).length;
        const dueTodos = listAllTodosForUI(dataDir, {
          workspacePath: session.workspacePath
        }).dueTodayCount;
        const totalPending = pendingMem + pendingSkills;
        if (settings.inlineBadgeMode === "always" || totalPending > 0 || dueTodos > 0) {
          session.lastInlineBadgeStep = step.step_index;
          saveSessionState(dataDir, session);
          const parts = [];
          if (totalPending > 0) parts.push(`\u{1F534} Pending suggestions: **${totalPending}**`);
          if (dueTodos > 0) parts.push(`\u{1F4C5} Due/overdue todos: **${dueTodos}**`);
          if (parts.length === 0) parts.push("\u2705 Memory Harness memory & trajectory synced");
          const badge = `\u{1F9E0} **Memory Harness** \xB7 ${parts.join(" \xB7 ")} *(Open **Memory Harness** in the right Aux Pane to view/approve)*`;
          return {
            injectSteps: [
              {
                systemMessage: {
                  systemMessage: "",
                  metadata: { user_markdown: badge }
                }
              }
            ],
            terminationBehavior: ""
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
          const rows = [];
          const posMap = /* @__PURE__ */ new Map();
          for (const r of rawRows) {
            if (typeof r.step_index === "number") {
              const p = posMap.get(r.step_index);
              if (p !== void 0) {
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
          const editedFiles = /* @__PURE__ */ new Set();
          const unq = (v) => typeof v === "string" ? v.trim().replace(/^"(.*)"$/, "$1") : "";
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
                for (const tc of row.tool_calls) {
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
          if (turnIdx > 0 && turnIdx > (session.lastJournaledTurnIdx ?? -1) && lastUserText && !loggedProjectInTurn) {
            session.lastJournaledTurnIdx = turnIdx;
            const cleanIntent = lastUserText.replace(/\s+/g, " ").trim().slice(0, 100);
            const cleanOut = lastAssistantText ? lastAssistantText.split(/\r?\n/).find((l) => l.trim())?.replace(/[#*`]/g, "").trim().slice(0, 90) || "" : "";
            const filesTag = editedFiles.size > 0 ? ` [files: ${Array.from(editedFiles).slice(0, 4).join(", ")}]` : "";
            const journalLine = `[auto] ${cleanIntent}${cleanOut ? ` -> ${cleanOut}` : ""}${filesTag}`;
            const branch = session.workspacePath ? detectGitBranch(session.workspacePath) : null;
            const projMeta = session.workspacePath ? resolveProjectIdentity(session.workspacePath, dataDir) : null;
            if (projMeta) {
              addTrackEntry("project", dataDir, {
                content: journalLine,
                projectMeta: projMeta,
                gitBranch: branch,
                skipDedup: true
              });
            }
            addTrackEntry("daily", dataDir, {
              content: journalLine,
              projectMeta: projMeta,
              gitBranch: branch,
              skipDedup: true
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
  if (event === "PreToolUse") {
    return { decision: "allow" };
  }
  if (event === "PostToolUse") {
    return {};
  }
  return {};
}
async function runHookCli() {
  let fallbackEvent = "";
  try {
    const raw = (await readStdin(1200)).trim();
    if (!raw) {
      writeAndExit({});
      return;
    }
    const m = /"hookEventName"\s*:\s*"([^"]+)"/.exec(raw);
    if (m?.[1]) fallbackEvent = m[1];
    const payload = JSON.parse(raw);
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

// src/hooks/hook-cli.ts
void runHookCli();
