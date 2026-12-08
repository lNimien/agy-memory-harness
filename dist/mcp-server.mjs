#!/usr/bin/env node
// agy-memory-harness MCP Server (bundled zero-dependency ESM)


// src/server/mcp-server.ts
import fs11 from "node:fs";
import path12 from "node:path";
import { fileURLToPath } from "node:url";

// src/core/backup-transfer.ts
import fs5 from "node:fs";
import path5 from "node:path";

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
function saveSettings(dataDir, patch) {
  return withLockSync(dataDir, () => {
    const current = loadSettings(dataDir);
    const next = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      if (v !== void 0) {
        next[k] = v;
      }
    }
    const validated = (() => {
      atomicWriteJsonSync(path.join(dataDir, "settings.json"), next);
      return loadSettings(dataDir);
    })();
    atomicWriteJsonSync(path.join(dataDir, "settings.json"), validated);
    return validated;
  });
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
function listGitBranches(cwd, timeoutMs = 1e3) {
  if (!cwd || !fs2.existsSync(cwd)) return [];
  try {
    const res = spawnSync("git", ["branch", "--format=%(refname:short)"], {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      windowsHide: true
    });
    if (res.status !== 0) return [];
    const lines = (res.stdout || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    return Array.from(new Set(lines));
  } catch {
    return [];
  }
}
function detectGitRoot(cwd, timeoutMs = 800) {
  if (!cwd || !fs2.existsSync(cwd)) return null;
  try {
    const res = spawnSync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      timeout: timeoutMs,
      encoding: "utf8",
      windowsHide: true
    });
    if (res.status !== 0) return null;
    const out = (res.stdout || "").trim();
    return out ? canonicalizePath(out) : null;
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
function listRegisteredProjects(dataDir) {
  const raw = readJsonSafeSync(
    getProjectsIndexPath(dataDir),
    {}
  );
  const map = raw.projects || {};
  return Object.values(map).sort(
    (a, b) => (b.lastSeenAt || "").localeCompare(a.lastSeenAt || "")
  );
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
function updateProjectMeta(projectId, dataDir, patch) {
  const indexPath = getProjectsIndexPath(dataDir);
  return withLockSync(dataDir, () => {
    const index = readJsonSafeSync(indexPath, {});
    const projects = index.projects || {};
    const existing = projects[projectId];
    if (!existing) return null;
    const updated = { ...existing, ...patch };
    projects[projectId] = updated;
    atomicWriteJsonSync(indexPath, { projects });
    return updated;
  });
}
function switchProjectStorageMode(projectId, targetMode, dataDir) {
  return withLockSync(dataDir, () => {
    const indexPath = getProjectsIndexPath(dataDir);
    const index = readJsonSafeSync(indexPath, {});
    const projects = index.projects || {};
    const meta = projects[projectId];
    if (!meta) {
      return { ok: false, project: null, copiedFiles: [], message: `Project not found: ${projectId}` };
    }
    if (meta.storageMode === targetMode) {
      return { ok: true, project: meta, copiedFiles: [], message: `Already in ${targetMode} mode` };
    }
    const fromDir = getProjectMemoryDir(meta, dataDir);
    const nextMeta = { ...meta, storageMode: targetMode };
    const toDir = getProjectMemoryDir(nextMeta, dataDir);
    const filesToMigrate = ["KEY.md", "KEY-archive.md", "PROJECT_LOG.md", "TODOS.md"];
    const copiedFiles = [];
    fs2.mkdirSync(toDir, { recursive: true });
    for (const fname of filesToMigrate) {
      const src = path2.join(fromDir, fname);
      const dst = path2.join(toDir, fname);
      if (fs2.existsSync(src)) {
        if (!fs2.existsSync(dst)) {
          fs2.copyFileSync(src, dst);
          copiedFiles.push(fname);
        } else {
          const dstContent = fs2.readFileSync(dst, "utf8").trim();
          const srcContent = fs2.readFileSync(src, "utf8").trim();
          if (!dstContent && srcContent) {
            fs2.copyFileSync(src, dst);
            copiedFiles.push(fname);
          }
        }
      }
    }
    projects[projectId] = nextMeta;
    atomicWriteJsonSync(indexPath, { projects });
    return {
      ok: true,
      project: nextMeta,
      copiedFiles,
      message: `Switched storage mode to ${targetMode} (${toDir})`
    };
  });
}

// src/core/memory-store.ts
import crypto2 from "node:crypto";
import fs4 from "node:fs";
import path4 from "node:path";

// src/core/todo-store.ts
import fs3 from "node:fs";
import path3 from "node:path";
var ENTRY_DELIMITER = "\n\xA7\n";
var TODO_HEADER = `<!--
Memory Harness Todo Format (entries separated by \xA7 on its own line):
  [YYYY-MM-DD HH:MM] [id: 8hex] [q1|q2|q3|q4]? [due: YYYY-MM-DD]? [status: pending|doing|done|blocked|cancelled] [cat: ...]? [done: YYYY-MM-DD HH:MM]?
  <todo description>
-->
`;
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
function serializeTodoItem(item) {
  const tags = [`[${item.time}]`, `[id: ${item.id}]`];
  if (item.originalTrack) tags.push(`[from: ${item.originalTrack}]`);
  if (item.quadrant) tags.push(`[${item.quadrant}]`);
  if (item.due) tags.push(`[due: ${item.due}]`);
  tags.push(`[status: ${item.status || "pending"}]`);
  if (item.cat && item.cat.trim()) tags.push(`[cat: ${item.cat.trim()}]`);
  if (item.doneAt) tags.push(`[done: ${item.doneAt}]`);
  return `${tags.join(" ")}
${item.text.trim()}`;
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
function writeTodosToFile(filePath, items) {
  if (items.length === 0) {
    atomicWriteTextSync(filePath, TODO_HEADER);
    return;
  }
  const serialized = items.map((item) => serializeTodoItem(item)).join(ENTRY_DELIMITER) + "\n";
  atomicWriteTextSync(filePath, `${TODO_HEADER}${serialized}`);
}
function addTodoItem(track, dataDir, input) {
  const cleanText = input.text.trim();
  if (!cleanText) throw new Error("Todo text cannot be empty");
  const filePath = resolveTodoFilePath(track, dataDir, input);
  return withLockSync(path3.dirname(filePath), () => {
    const { items } = readTodosFromTrack(track, dataDir, input);
    const id = input.id || randomHex8();
    const time = input.time || nowDateTimeStr();
    const status = input.status || "pending";
    const doneAt = status === "done" ? nowDateTimeStr() : null;
    const raw = serializeTodoItem({
      id,
      time,
      quadrant: input.quadrant || null,
      due: input.due || null,
      status,
      cat: input.cat || null,
      doneAt,
      originalTrack: input.originalTrack || null,
      text: cleanText
    });
    const item = {
      id,
      track,
      time,
      quadrant: input.quadrant || null,
      due: input.due || null,
      status,
      cat: input.cat || null,
      doneAt,
      originalTrack: input.originalTrack || null,
      text: cleanText,
      raw,
      filePath
    };
    items.push(item);
    writeTodosToFile(filePath, items);
    return item;
  });
}
function listAllDailyTodoFiles(dataDir) {
  const dir = path3.join(dataDir, "daily");
  if (!fs3.existsSync(dir)) return [];
  return fs3.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.todo\.md$/.test(f)).map((f) => ({ date: f.slice(0, 10), filePath: path3.join(dir, f) })).sort((a, b) => b.date.localeCompare(a.date));
}
function allSearchableTodoFiles(dataDir, opts) {
  const list = [
    { track: "life", filePath: resolveTodoFilePath("life", dataDir) },
    { track: "work", filePath: resolveTodoFilePath("work", dataDir) },
    { track: "todo-archive", filePath: resolveTodoFilePath("todo-archive", dataDir) }
  ];
  if (opts?.workspacePath || opts?.projectMeta) {
    list.push({ track: "project", filePath: resolveTodoFilePath("project", dataDir, opts) });
  }
  const index = readJsonSafeSync(
    path3.join(dataDir, "projects_index.json"),
    {}
  );
  for (const pm of Object.values(index.projects || {})) {
    const p = resolveTodoFilePath("project", dataDir, { projectMeta: pm });
    if (!list.some((x) => x.filePath === p)) {
      list.push({ track: "project", filePath: p });
    }
  }
  for (const df of listAllDailyTodoFiles(dataDir)) {
    list.push({ track: "daily", filePath: df.filePath });
  }
  return list;
}
function updateTodoById(dataDir, id, patch, opts) {
  const files = allSearchableTodoFiles(dataDir, opts);
  for (const entry of files) {
    if (!fs3.existsSync(entry.filePath)) continue;
    const result = withLockSync(path3.dirname(entry.filePath), () => {
      const raw = fs3.readFileSync(entry.filePath, "utf8");
      const stripped = stripTodoHeader(raw).trim();
      const blocks = stripped ? stripped.split(/\r?\n§\r?\n/).map((b) => b.trim()).filter(Boolean) : [];
      if (stripped && blocks.length === 0) {
        backupDriftedFileSync(entry.filePath);
        return null;
      }
      const items = blocks.map((b) => parseTodoEntry(b, entry.track, entry.filePath)).filter((x) => Boolean(x));
      const idx = items.findIndex((i) => i.id === id);
      if (idx === -1) return null;
      const cur = items[idx];
      const nextStatus = patch.status !== void 0 ? patch.status : cur.status;
      const doneAt = nextStatus === "done" ? cur.doneAt || nowDateTimeStr() : patch.status !== void 0 ? null : cur.doneAt;
      const updated = {
        ...cur,
        status: nextStatus,
        text: patch.text !== void 0 ? patch.text.trim() : cur.text,
        quadrant: patch.quadrant !== void 0 ? patch.quadrant : cur.quadrant,
        due: patch.due !== void 0 ? patch.due : cur.due,
        cat: patch.cat !== void 0 ? patch.cat : cur.cat,
        doneAt
      };
      updated.raw = serializeTodoItem(updated);
      items[idx] = updated;
      writeTodosToFile(entry.filePath, items);
      return updated;
    });
    if (result) {
      return { ok: true, item: result, message: `Updated todo ${id}` };
    }
  }
  return { ok: false, message: `Todo ${id} not found` };
}
function removeTodoById(dataDir, id, opts) {
  const files = allSearchableTodoFiles(dataDir, opts);
  for (const entry of files) {
    if (!fs3.existsSync(entry.filePath)) continue;
    const removed = withLockSync(path3.dirname(entry.filePath), () => {
      const raw = fs3.readFileSync(entry.filePath, "utf8");
      const stripped = stripTodoHeader(raw).trim();
      const blocks = stripped ? stripped.split(/\r?\n§\r?\n/).map((b) => b.trim()).filter(Boolean) : [];
      const items = blocks.map((b) => parseTodoEntry(b, entry.track, entry.filePath)).filter((x) => Boolean(x));
      const next = items.filter((i) => i.id !== id);
      if (next.length === items.length) return false;
      writeTodosToFile(entry.filePath, next);
      return true;
    });
    if (removed) return { ok: true, message: `Removed todo ${id}` };
  }
  return { ok: false, message: `Todo ${id} not found` };
}
function listSmartTodos(dataDir, opts) {
  const today = todayDateStr();
  const collected = [];
  if (opts?.track) {
    collected.push(...readTodosFromTrack(opts.track, dataDir, opts).items);
  } else {
    collected.push(...readTodosFromTrack("daily", dataDir, { date: today }).items);
    if (opts?.workspacePath || opts?.projectMeta) {
      collected.push(...readTodosFromTrack("project", dataDir, opts).items);
    }
    collected.push(...readTodosFromTrack("work", dataDir).items);
    collected.push(...readTodosFromTrack("life", dataDir).items);
  }
  let items = collected;
  if (opts?.status) {
    items = items.filter((i) => i.status === opts.status);
  } else if (!opts?.all) {
    items = items.filter((i) => i.status === "pending" || i.status === "doing" || i.status === "blocked");
    items = items.filter((i) => {
      const isOverdueOrToday = i.due && i.due <= today;
      const isProjectOrDaily = i.track === "project" || i.track === "daily";
      const isImportant = i.quadrant === "q1" || i.quadrant === "q2";
      return Boolean(isOverdueOrToday || isProjectOrDaily || isImportant);
    });
  }
  if (opts?.quadrant) {
    items = items.filter((i) => i.quadrant === opts.quadrant);
  }
  const score = (item) => {
    let s = 0;
    if (item.due && item.due < today) s -= 1e3;
    else if (item.due === today) s -= 500;
    if (item.status === "doing") s -= 120;
    if (item.quadrant === "q1") s -= 80;
    else if (item.quadrant === "q2") s -= 60;
    else if (item.quadrant === "q3") s -= 30;
    if (item.track === "project") s -= 20;
    return s;
  };
  items.sort((a, b) => score(a) - score(b));
  const limit = opts?.limit ?? (opts?.all ? 200 : 8);
  return limit > 0 ? items.slice(0, limit) : items;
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
var ENTRY_DELIMITER2 = "\n\xA7\n";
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
  const joined = entries.map((e) => e.raw.trim()).join(ENTRY_DELIMITER2) + "\n";
  return withHeader ? `${MEMORY_FILE_HEADER}${joined}` : joined;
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
function updateTrackEntry(track, dataDir, entryId, patch) {
  const meta = patch.projectMeta || (patch.workspacePath ? resolveProjectIdentity(patch.workspacePath, dataDir) : null);
  const filePath = resolveTrackFilePath(track, dataDir, {
    workspacePath: patch.workspacePath,
    projectMeta: meta,
    date: patch.date
  });
  if (!fs4.existsSync(filePath)) {
    return { ok: false, message: `Track file not found: ${filePath}` };
  }
  return withLockSync(path4.dirname(filePath), () => {
    const raw = fs4.readFileSync(filePath, "utf8");
    const entries = parseMemoryText(raw);
    assertNoDriftBeforeRewrite(filePath, raw, entries);
    const idx = entries.findIndex((e) => e.id === entryId);
    if (idx === -1) {
      return { ok: false, message: `Entry ${entryId} not found in ${track}` };
    }
    const cur = entries[idx];
    const updatedRaw = serializeEntry({
      id: cur.id,
      date: cur.date,
      gitBranches: cur.gitBranches,
      projectLabel: cur.projectLabel,
      branches: patch.branches !== void 0 ? patch.branches : cur.branches,
      summary: patch.summary !== void 0 ? patch.summary : cur.summary,
      body: patch.content !== void 0 ? stripModelTags(patch.content) : cur.body
    });
    const updatedParsed = parseSingleEntry(updatedRaw);
    entries[idx] = updatedParsed;
    atomicWriteTextSync(filePath, serializeMemoryEntries(entries, true));
    if (track === "user" || track === "memory" || track === "key") {
      bumpStateRevision(dataDir, meta?.id);
    }
    return { ok: true, entry: updatedParsed, message: "Updated" };
  });
}
function removeTrackEntry(track, dataDir, entryId, opts) {
  const meta = opts?.projectMeta || (opts?.workspacePath ? resolveProjectIdentity(opts.workspacePath, dataDir) : null);
  const filePath = resolveTrackFilePath(track, dataDir, {
    workspacePath: opts?.workspacePath,
    projectMeta: meta,
    date: opts?.date
  });
  if (!fs4.existsSync(filePath)) {
    return { ok: false, message: `Track file not found: ${filePath}` };
  }
  return withLockSync(path4.dirname(filePath), () => {
    const raw = fs4.readFileSync(filePath, "utf8");
    const entries = parseMemoryText(raw);
    assertNoDriftBeforeRewrite(filePath, raw, entries);
    const idx = entries.findIndex((e) => e.id === entryId);
    if (idx === -1) {
      return { ok: false, message: `Entry ${entryId} not found` };
    }
    const [removed] = entries.splice(idx, 1);
    atomicWriteTextSync(filePath, serializeMemoryEntries(entries, true));
    if (track === "user" || track === "memory" || track === "key") {
      bumpStateRevision(dataDir, meta?.id);
    }
    return { ok: true, removed, message: "Removed" };
  });
}
function moveEntryBetweenTrackAndArchive(fromTrack, dataDir, entryId, opts) {
  const pairMap = {
    user: "user-archive",
    "user-archive": "user",
    memory: "memory-archive",
    "memory-archive": "memory",
    key: "key-archive",
    "key-archive": "key"
  };
  const toTrack = pairMap[fromTrack];
  if (!toTrack) return { ok: false, message: `Invalid archive move source: ${fromTrack}` };
  const rem = removeTrackEntry(fromTrack, dataDir, entryId, opts);
  if (!rem.ok || !rem.removed) return { ok: false, message: rem.message };
  addTrackEntry(toTrack, dataDir, {
    content: rem.removed.body,
    summary: rem.removed.summary,
    branches: rem.removed.branches,
    workspacePath: opts?.workspacePath,
    projectMeta: opts?.projectMeta,
    skipDedup: true,
    preserveId: rem.removed.id,
    preserveDate: rem.removed.date || void 0
  });
  return { ok: true, toTrack, message: `Moved entry ${entryId} from ${fromTrack} to ${toTrack}` };
}
function promoteOrDemoteMemoryEntry(dataDir, input) {
  const toTrack = input.fromTrack === "key" ? "memory" : "key";
  const meta = input.projectMeta || (input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null);
  if (!meta) {
    return { ok: false, toTrack, message: "Bind an active project workspace to migrate memory between project and global." };
  }
  const { entries } = readTrackEntries(input.fromTrack, dataDir, { projectMeta: meta });
  const targetEntry = entries.find((e) => e.id === input.entryId);
  if (!targetEntry) {
    return { ok: false, toTrack, message: `Entry ${input.entryId} not found` };
  }
  const addRes = addTrackEntry(toTrack, dataDir, {
    content: targetEntry.body,
    summary: targetEntry.summary,
    branches: toTrack === "key" ? targetEntry.branches : null,
    projectMeta: meta,
    preserveDate: targetEntry.date || void 0
  });
  if (!input.copyOnly) {
    removeTrackEntry(input.fromTrack, dataDir, input.entryId, { projectMeta: meta });
  }
  return {
    ok: true,
    toTrack,
    message: toTrack === "memory" ? `Promoted #${input.entryId} to global shared memory (MEMORY.md)${addRes.deduplicated ? " (merged with existing global memory)" : ""}` : `Moved #${input.entryId} to project "${meta.name}" memory (KEY.md)${addRes.deduplicated ? " (merged with existing project memory)" : ""}`
  };
}
function listDailyLogDates(dataDir) {
  const dailyDir = path4.join(dataDir, "daily");
  if (!fs4.existsSync(dailyDir)) return [];
  return fs4.readdirSync(dailyDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse();
}
function queryMemoryEntries(track, dataDir, opts = {}) {
  const collectDailyDates = () => {
    const dailyDir = path4.join(dataDir, "daily");
    if (!fs4.existsSync(dailyDir)) return [];
    return fs4.readdirSync(dailyDir).filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f)).map((f) => f.slice(0, 10)).sort().reverse();
  };
  let entries = [];
  if (track === "daily" && !opts.date && (opts.since || opts.until || opts.filter)) {
    const dates = collectDailyDates();
    for (const d of dates) {
      if (opts.since && d < opts.since) continue;
      if (opts.until && d > opts.until) continue;
      const dayRead = readTrackEntries("daily", dataDir, { date: d });
      for (const item of dayRead.entries) {
        entries.push({ ...item, date: `${d} ${item.date || ""}`.trim() });
      }
    }
  } else {
    entries = readTrackEntries(track, dataDir, opts).entries;
  }
  if (opts.branch && track === "key") {
    const br = opts.branch.trim();
    entries = entries.filter((e) => !e.branches || e.branches.includes(br));
  }
  if (opts.since && track !== "daily") {
    entries = entries.filter((e) => !e.date || e.date.slice(0, 10) >= opts.since);
  }
  if (opts.until && track !== "daily") {
    entries = entries.filter((e) => !e.date || e.date.slice(0, 10) <= opts.until);
  }
  if (opts.filter && opts.filter.trim()) {
    const q = opts.filter.trim().toLowerCase();
    entries = entries.filter(
      (e) => e.body.toLowerCase().includes(q) || e.summary && e.summary.toLowerCase().includes(q) || e.id.toLowerCase().includes(q)
    );
  }
  if (opts.recent !== false) {
    entries = [...entries].reverse();
  }
  if (opts.limit && opts.limit > 0) {
    entries = entries.slice(0, opts.limit);
  }
  return entries;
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
function proposeSuggestion(dataDir, input) {
  const cleanContent = stripModelTags(input.content);
  if (!cleanContent) {
    throw new Error("Suggestion content cannot be empty");
  }
  const meta = input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null;
  return withLockSync(dataDir, () => {
    const filePath = getSuggestionsPath(dataDir);
    const data = readJsonSafeSync(filePath, {});
    const items = Array.isArray(data.items) ? data.items : [];
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const existing = items.find(
      (item2) => item2.kind === input.kind && item2.target === input.target && (item2.projectId || null) === (meta?.id || null) && computeBigramJaccard(item2.content, cleanContent) >= 0.72
    );
    if (existing) {
      existing.count += 1;
      existing.updatedAt = now;
      if (input.summary && !existing.summary) existing.summary = input.summary;
      if (input.reason && !existing.reason) existing.reason = input.reason;
      if (input.branches && input.branches.length > 0 && !existing.branches) {
        existing.branches = input.branches;
      }
      atomicWriteJsonSync(filePath, { items });
      return { item: existing, deduplicated: true };
    }
    const item = {
      id: randomHex8(),
      kind: input.kind,
      target: input.target,
      content: cleanContent,
      summary: input.summary?.trim() || void 0,
      branches: input.branches || null,
      quadrant: input.quadrant || null,
      due: input.due || null,
      cat: input.cat || null,
      projectId: meta?.id || null,
      projectName: meta?.name || null,
      workspacePath: meta?.path || input.workspacePath || null,
      reason: input.reason?.trim() || void 0,
      count: 1,
      createdAt: now,
      updatedAt: now
    };
    items.push(item);
    atomicWriteJsonSync(filePath, { items });
    return { item, deduplicated: false };
  });
}
function rejectSuggestion(dataDir, id) {
  return withLockSync(dataDir, () => {
    const filePath = getSuggestionsPath(dataDir);
    const data = readJsonSafeSync(filePath, {});
    const items = Array.isArray(data.items) ? data.items : [];
    const next = items.filter((i) => i.id !== id);
    if (next.length === items.length) return false;
    atomicWriteJsonSync(filePath, { items: next });
    return true;
  });
}
function consumeSuggestion(dataDir, id) {
  return withLockSync(dataDir, () => {
    const filePath = getSuggestionsPath(dataDir);
    const data = readJsonSafeSync(filePath, {});
    const items = Array.isArray(data.items) ? data.items : [];
    const idx = items.findIndex((i) => i.id === id);
    if (idx === -1) return null;
    const [item] = items.splice(idx, 1);
    atomicWriteJsonSync(filePath, { items });
    return item || null;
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
function listRecordedSessions(dataDir) {
  const dir = path4.join(dataDir, "sessions");
  if (!fs4.existsSync(dir)) return [];
  const out = [];
  for (const fname of fs4.readdirSync(dir)) {
    if (!fname.endsWith(".json")) continue;
    const rec = readJsonSafeSync(path4.join(dir, fname), null);
    if (rec && rec.conversationId) out.push(rec);
  }
  return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

// src/core/backup-transfer.ts
function exportMemoryBundle(dataDir, opts) {
  const defaultPath = path5.join(
    dataDir,
    "backups",
    `memory-harness-backup-${todayDateStr()}.json`
  );
  const outputPath = opts?.outputPath?.trim() ? path5.resolve(expandTilde(opts.outputPath.trim())) : defaultPath;
  const settings = loadSettings(dataDir);
  const userEntries = readTrackEntries("user", dataDir).entries;
  const memEntries = readTrackEntries("memory", dataDir).entries;
  const userArchive = readTrackEntries("user-archive", dataDir).entries;
  const memArchive = readTrackEntries("memory-archive", dataDir).entries;
  const registered = listRegisteredProjects(dataDir);
  if (opts?.activeProject && !registered.some((p) => p.id === opts.activeProject.id)) {
    registered.unshift(opts.activeProject);
  }
  const projectsOut = registered.map((proj) => ({
    name: proj.name,
    path: proj.path,
    storageMode: proj.storageMode,
    key: readTrackEntries("key", dataDir, { projectMeta: proj }).entries,
    keyArchive: readTrackEntries("key-archive", dataDir, { projectMeta: proj }).entries,
    projectLog: readTrackEntries("project", dataDir, { projectMeta: proj }).entries.slice(-120)
  }));
  const todosData = listAllTodosForUI(dataDir, {
    projectMeta: opts?.activeProject || registered[0] || null
  });
  const mapTodo = (items) => items.map((t) => ({
    text: t.text,
    quadrant: t.quadrant,
    due: t.due,
    status: t.status,
    cat: t.cat
  }));
  const bundle = {
    schemaVersion: 1,
    plugin: "antigravity-memory-harness",
    exportedAt: (/* @__PURE__ */ new Date()).toISOString(),
    settings: {
      autoJournalEnabled: settings.autoJournalEnabled,
      reviewEnabled: settings.reviewEnabled,
      reviewInterval: settings.reviewInterval,
      keyBranchFilter: settings.keyBranchFilter,
      injectRecentProjectLog: settings.injectRecentProjectLog,
      uiLang: settings.uiLang,
      uiTheme: settings.uiTheme
    },
    global: {
      user: userEntries,
      memory: memEntries,
      userArchive,
      memoryArchive: memArchive
    },
    projects: projectsOut,
    todos: {
      project: mapTodo(todosData.project),
      work: mapTodo(todosData.work),
      life: mapTodo(todosData.life),
      daily: mapTodo(todosData.daily)
    }
  };
  atomicWriteJsonSync(outputPath, bundle);
  const totalTodos = bundle.todos.project.length + bundle.todos.work.length + bundle.todos.life.length + bundle.todos.daily.length;
  return {
    ok: true,
    outputPath,
    counts: {
      user: userEntries.length,
      memory: memEntries.length,
      projects: projectsOut.length,
      todos: totalTodos
    },
    message: `Backup exported to ${outputPath} (global: ${memEntries.length + userEntries.length}, projects: ${projectsOut.length}, todos: ${totalTodos})`
  };
}
function importEntriesIntoTrack(filePath, track, dataDir, opts) {
  if (!fs5.existsSync(filePath)) return;
  const raw = fs5.readFileSync(filePath, "utf8");
  const parsed = parseMemoryText(raw);
  for (const entry of parsed) {
    const res = addTrackEntry(track, dataDir, {
      content: entry.body,
      summary: entry.summary,
      branches: entry.branches,
      projectMeta: opts.projectMeta || null,
      preserveDate: entry.date || void 0,
      skipDedup: track === "project" || track.endsWith("-archive")
    });
    if (res.deduplicated) {
      opts.report.skippedDuplicate++;
    } else if (typeof opts.report.imported[opts.counterKey] === "number") {
      opts.report.imported[opts.counterKey]++;
    }
  }
}
function importJsonBundle(bundle, dataDir, activeWs, report) {
  const pushGlobal = (items, track, counterKey) => {
    for (const e of items || []) {
      const res = addTrackEntry(track, dataDir, {
        content: e.body,
        summary: e.summary,
        branches: e.branches,
        preserveDate: e.date || void 0,
        skipDedup: track.endsWith("-archive")
      });
      if (res.deduplicated) report.skippedDuplicate++;
      else if (counterKey) report.imported[counterKey]++;
    }
  };
  pushGlobal(bundle.global?.user, "user", "user");
  pushGlobal(bundle.global?.memory, "memory", "memory");
  pushGlobal(bundle.global?.userArchive, "user-archive");
  pushGlobal(bundle.global?.memoryArchive, "memory-archive");
  for (const proj of bundle.projects || []) {
    const targetPath = proj.path && fs5.existsSync(proj.path) ? proj.path : activeWs || path5.join(dataDir, "imported-projects", proj.name || "project");
    const meta = resolveProjectIdentity(targetPath, dataDir);
    for (const e of proj.key || []) {
      const res = addTrackEntry("key", dataDir, {
        content: e.body,
        summary: e.summary,
        branches: e.branches,
        projectMeta: meta,
        preserveDate: e.date || void 0
      });
      if (res.deduplicated) report.skippedDuplicate++;
      else report.imported.key++;
    }
    for (const e of proj.keyArchive || []) {
      addTrackEntry("key-archive", dataDir, {
        content: e.body,
        summary: e.summary,
        branches: e.branches,
        projectMeta: meta,
        preserveDate: e.date || void 0,
        skipDedup: true
      });
    }
    for (const e of proj.projectLog || []) {
      addTrackEntry("project", dataDir, {
        content: e.body,
        summary: e.summary,
        projectMeta: meta,
        preserveDate: e.date || void 0,
        skipDedup: true
      });
      report.imported.projectLog++;
    }
  }
  for (const tr of ["project", "work", "life", "daily"]) {
    const list = bundle.todos?.[tr] || [];
    const activeMeta = tr === "project" && activeWs ? resolveProjectIdentity(activeWs, dataDir) : null;
    for (const item of list) {
      if (!item.text?.trim()) continue;
      addTodoItem(tr, dataDir, {
        text: item.text,
        quadrant: item.quadrant || null,
        due: item.due || null,
        cat: item.cat || null,
        status: item.status || "pending",
        workspacePath: activeWs,
        projectMeta: activeMeta
      });
      report.imported.todos++;
    }
  }
}
function importMarkdownDir(sourceDir, dataDir, activeWs, report) {
  importEntriesIntoTrack(path5.join(sourceDir, "USER.md"), "user", dataDir, {
    report,
    counterKey: "user"
  });
  importEntriesIntoTrack(path5.join(sourceDir, "MEMORY.md"), "memory", dataDir, {
    report,
    counterKey: "memory"
  });
  importEntriesIntoTrack(path5.join(sourceDir, "global", "USER.md"), "user", dataDir, {
    report,
    counterKey: "user"
  });
  importEntriesIntoTrack(path5.join(sourceDir, "global", "MEMORY.md"), "memory", dataDir, {
    report,
    counterKey: "memory"
  });
  if (activeWs) {
    const activeMeta = resolveProjectIdentity(activeWs, dataDir);
    importEntriesIntoTrack(path5.join(sourceDir, "KEY.md"), "key", dataDir, {
      projectMeta: activeMeta,
      report,
      counterKey: "key"
    });
  }
  const srcTodo = path5.join(sourceDir, "TODO.md");
  if (fs5.existsSync(srcTodo)) {
    for (const item of readTodoFile(srcTodo)) {
      addTodoItem("work", dataDir, {
        text: item.text,
        quadrant: item.quadrant,
        due: item.due,
        cat: item.cat,
        status: item.status
      });
      report.imported.todos++;
    }
  }
  const projectsDir = path5.join(sourceDir, "projects");
  if (fs5.existsSync(projectsDir)) {
    for (const ent of fs5.readdirSync(projectsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const pDir = path5.join(projectsDir, ent.name);
      const targetWs = activeWs || path5.join(dataDir, "imported-projects", ent.name);
      const pMeta = resolveProjectIdentity(targetWs, dataDir);
      importEntriesIntoTrack(path5.join(pDir, "KEY.md"), "key", dataDir, {
        projectMeta: pMeta,
        report,
        counterKey: "key"
      });
      importEntriesIntoTrack(path5.join(pDir, "PROJECT_LOG.md"), "project", dataDir, {
        projectMeta: pMeta,
        report,
        counterKey: "projectLog"
      });
    }
  }
  const sugFile = path5.join(sourceDir, "SUGGESTIONS.jsonl");
  if (fs5.existsSync(sugFile)) {
    for (const line of fs5.readFileSync(sugFile, "utf8").split(/\r?\n/).filter(Boolean)) {
      try {
        const obj = JSON.parse(line);
        if (!obj.content) continue;
        const target = obj.target === "user" || obj.target === "memory" || obj.target === "key" ? obj.target : "memory";
        proposeSuggestion(dataDir, {
          kind: "memory",
          target,
          content: obj.content,
          summary: obj.summary,
          workspacePath: activeWs,
          reason: "Imported from external suggestions file"
        });
        report.imported.suggestions++;
      } catch {
      }
    }
  }
}
function importMemoryBundle(input) {
  const resolved = path5.resolve(expandTilde(input.sourcePath.trim()));
  const report = {
    ok: false,
    sourcePath: resolved,
    imported: {
      user: 0,
      memory: 0,
      key: 0,
      projectLog: 0,
      todos: 0,
      suggestions: 0
    },
    skippedDuplicate: 0,
    message: ""
  };
  if (!input.sourcePath.trim() || !fs5.existsSync(resolved)) {
    report.message = `Backup file or directory not found: ${resolved}`;
    return report;
  }
  const st = fs5.statSync(resolved);
  if (st.isFile()) {
    try {
      const raw = JSON.parse(fs5.readFileSync(resolved, "utf8"));
      if (!raw || raw.schemaVersion !== 1 || !raw.global) {
        report.message = "Invalid JSON memory backup format (requires schemaVersion: 1)";
        return report;
      }
      importJsonBundle(raw, input.dataDir, input.activeWorkspacePath || null, report);
      report.ok = true;
    } catch (err) {
      report.message = `Failed to read JSON backup: ${err instanceof Error ? err.message : String(err)}`;
      return report;
    }
  } else if (st.isDirectory()) {
    importMarkdownDir(resolved, input.dataDir, input.activeWorkspacePath || null, report);
    report.ok = true;
  } else {
    report.message = `Unsupported path type: ${resolved}`;
    return report;
  }
  const c = report.imported;
  report.message = `Import complete: USER +${c.user} \xB7 MEMORY +${c.memory} \xB7 KEY +${c.key} \xB7 Todos +${c.todos} \xB7 Suggestions +${c.suggestions}` + (report.skippedDuplicate > 0 ? ` (${report.skippedDuplicate} duplicates skipped)` : "");
  return report;
}

// src/core/git-sync.ts
import { spawnSync as spawnSync2 } from "node:child_process";
import fs6 from "node:fs";
import path6 from "node:path";
function runGit(cwd, args, timeoutMs = 8e3) {
  const res = spawnSync2("git", args, {
    cwd,
    encoding: "utf8",
    timeout: timeoutMs,
    windowsHide: true
  });
  return {
    ok: res.status === 0,
    stdout: (res.stdout || "").trim(),
    stderr: (res.stderr || "").trim()
  };
}
function resolveRemoteUrl(meta) {
  if (meta.sharedRemoteUrl && meta.sharedRemoteUrl.trim()) {
    return meta.sharedRemoteUrl.trim();
  }
  if (fs6.existsSync(path6.join(meta.path, ".git"))) {
    const res = runGit(meta.path, ["remote", "get-url", "origin"], 2e3);
    if (res.ok && res.stdout) return res.stdout;
  }
  return "";
}
function getGitSyncStatus(meta, dataDir) {
  if (!meta) {
    return { configured: false, branchName: "", remoteUrl: "", dirtyCount: 0, message: "No active project" };
  }
  const branchName = `memory-harness/${meta.id}`;
  const remoteUrl = resolveRemoteUrl(meta);
  const stageDir = path6.join(dataDir, "sync-staging", meta.id);
  const memDir = getProjectMemoryDir(meta, dataDir);
  const tracked = ["KEY.md", "KEY-archive.md", "PROJECT_LOG.md", "TODOS.md"];
  let dirtyCount = 0;
  for (const f of tracked) {
    if (fs6.existsSync(path6.join(memDir, f))) dirtyCount++;
  }
  return {
    configured: Boolean(remoteUrl),
    branchName,
    remoteUrl,
    dirtyCount,
    message: remoteUrl ? fs6.existsSync(path6.join(stageDir, ".git")) ? `Ready on isolated branch ${branchName}` : `Remote ready (${branchName}); click Sync to initialize isolated staging` : "No git remote detected; specify a shared private memory repo URL or configure git origin"
  };
}
function syncProjectMemoryWithGit(meta, dataDir, opts = {}) {
  if (opts.remoteUrl !== void 0) {
    updateProjectMeta(meta.id, dataDir, {
      sharedRemoteUrl: opts.remoteUrl.trim() || void 0,
      gitSyncEnabled: true
    });
    meta = { ...meta, sharedRemoteUrl: opts.remoteUrl.trim() || void 0 };
  }
  const remoteUrl = resolveRemoteUrl(meta);
  if (!remoteUrl) {
    return {
      ok: false,
      mergedEntries: 0,
      message: "No git remote URL available (configure git origin or enter a shared memory repo URL)."
    };
  }
  const branchName = `memory-harness/${meta.id}`;
  const stageDir = path6.join(dataDir, "sync-staging", meta.id);
  const memDir = getProjectMemoryDir(meta, dataDir);
  fs6.mkdirSync(stageDir, { recursive: true });
  fs6.mkdirSync(memDir, { recursive: true });
  if (!fs6.existsSync(path6.join(stageDir, ".git"))) {
    const init = runGit(stageDir, ["init"]);
    if (!init.ok) return { ok: false, mergedEntries: 0, message: `git init failed: ${init.stderr}` };
    runGit(stageDir, ["config", "user.name", "Memory Harness"]);
    runGit(stageDir, ["config", "user.email", "memory-harness@local"]);
    runGit(stageDir, ["remote", "add", "origin", remoteUrl]);
  } else {
    runGit(stageDir, ["remote", "set-url", "origin", remoteUrl]);
  }
  const fetchRes = runGit(stageDir, ["fetch", "origin", branchName]);
  let mergedEntries = 0;
  if (fetchRes.ok) {
    const checkoutRes = runGit(stageDir, ["checkout", "-B", branchName, "FETCH_HEAD"]);
    if (!checkoutRes.ok) {
      runGit(stageDir, ["checkout", "--orphan", branchName]);
    }
  } else {
    const hasHead = runGit(stageDir, ["rev-parse", "--verify", branchName]).ok;
    if (hasHead) runGit(stageDir, ["checkout", branchName]);
    else runGit(stageDir, ["checkout", "--orphan", branchName]);
  }
  for (const fname of ["KEY.md", "KEY-archive.md", "PROJECT_LOG.md"]) {
    const localFile = path6.join(memDir, fname);
    const stageFile = path6.join(stageDir, fname);
    const localEntries = fs6.existsSync(localFile) ? parseMemoryText(fs6.readFileSync(localFile, "utf8")) : [];
    const remoteEntries = fs6.existsSync(stageFile) ? parseMemoryText(fs6.readFileSync(stageFile, "utf8")) : [];
    const byId = /* @__PURE__ */ new Map();
    for (const e of remoteEntries) byId.set(e.id, e);
    for (const e of localEntries) {
      if (!byId.has(e.id)) {
        byId.set(e.id, e);
      } else {
        byId.set(e.id, e);
      }
    }
    const remoteNewCount = remoteEntries.filter(
      (re) => !localEntries.some((le) => le.id === re.id)
    ).length;
    mergedEntries += remoteNewCount;
    const mergedList = Array.from(byId.values());
    if (mergedList.length > 0) {
      const text = serializeMemoryEntries(mergedList, true);
      fs6.writeFileSync(localFile, text, "utf8");
      fs6.writeFileSync(stageFile, text, "utf8");
    }
  }
  const localTodo = path6.join(memDir, "TODOS.md");
  const stageTodo = path6.join(stageDir, "TODOS.md");
  if (fs6.existsSync(localTodo)) {
    fs6.copyFileSync(localTodo, stageTodo);
  } else if (fs6.existsSync(stageTodo)) {
    fs6.copyFileSync(stageTodo, localTodo);
  }
  runGit(stageDir, ["add", "-A"]);
  const status = runGit(stageDir, ["status", "--porcelain"]);
  if (status.stdout) {
    const commit = runGit(stageDir, [
      "commit",
      "-m",
      `chore(memory-harness): sync ${meta.name} (${(/* @__PURE__ */ new Date()).toISOString()})`
    ]);
    if (!commit.ok) {
      return { ok: false, mergedEntries, message: `git commit failed: ${commit.stderr}` };
    }
  }
  if (opts.push) {
    const push = runGit(stageDir, ["push", "-u", "origin", branchName], 15e3);
    if (!push.ok) {
      return {
        ok: false,
        mergedEntries,
        message: `Local merge succeeded (${mergedEntries} remote entries), but push failed: ${push.stderr}`
      };
    }
    return {
      ok: true,
      mergedEntries,
      message: `Synced & pushed to ${branchName} (+${mergedEntries} remote entries merged)`
    };
  }
  return {
    ok: true,
    mergedEntries,
    message: `Fetched & committed locally on ${branchName} (+${mergedEntries} remote entries merged; push skipped)`
  };
}

// src/core/native-rules.ts
import fs7 from "node:fs";
import path7 from "node:path";
var RULE_FILE_CAP_BYTES = 24e3;
var RULE_AGGREGATE_TOKEN_BUDGET = 2e4;
function readHostConfigDisabledPlugins() {
  const cfgPath = path7.join(getGeminiConfigDir(), "config.json");
  const cfg = readJsonSafeSync(
    cfgPath,
    null
  );
  const disabled = /* @__PURE__ */ new Set();
  const map = cfg?.plugins;
  if (map && typeof map === "object") {
    for (const [k, v] of Object.entries(map)) {
      if (v && v.enabled === false) {
        disabled.add(k);
      }
    }
  }
  return disabled;
}
function slugifyRuleName(raw) {
  const clean = raw.replace(/\.md$/i, "").toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64);
  return clean || `rule-${Date.now().toString(36)}`;
}
function buildRuleItem(opts) {
  try {
    if (!fs7.existsSync(opts.filePath)) return null;
    const st = fs7.statSync(opts.filePath);
    if (!st.isFile()) return null;
    const content = fs7.readFileSync(opts.filePath, "utf8");
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const estimatedTokens = Math.max(1, Math.ceil(sizeBytes / 3.6));
    const lines = content.replace(/^---[\s\S]*?---\s*/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith(">") && !l.startsWith("<!--"));
    const preview = (lines.slice(0, 3).join(" \xB7 ") || content.slice(0, 140)).slice(0, 160);
    return {
      id: Buffer.from(opts.filePath).toString("base64url").slice(0, 20),
      name: path7.basename(opts.filePath),
      scope: opts.scope,
      kind: opts.kind,
      filePath: opts.filePath,
      relPath: opts.relPath,
      editable: opts.editable,
      deletable: opts.deletable,
      sizeBytes,
      estimatedTokens,
      overFileCap: sizeBytes > RULE_FILE_CAP_BYTES,
      pluginName: opts.pluginName,
      content,
      preview
    };
  } catch {
    return null;
  }
}
function inspectNativeRules(workspacePath) {
  const seenPaths = /* @__PURE__ */ new Set();
  const projectRules = [];
  const globalRules = [];
  const pluginRules = [];
  const pushUnique = (target, item) => {
    if (!item) return;
    const key = canonicalizePath(item.filePath).toLowerCase();
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    target.push(item);
  };
  let resolvedWs = null;
  if (workspacePath && workspacePath.trim() && fs7.existsSync(workspacePath)) {
    resolvedWs = canonicalizePath(workspacePath);
    const gitRoot = detectGitRoot(resolvedWs);
    const dirsToCheck = [];
    let cur = resolvedWs;
    for (let depth = 0; depth < 8; depth++) {
      dirsToCheck.push(cur);
      if (gitRoot && canonicalizePath(cur).toLowerCase() === gitRoot.toLowerCase()) break;
      const parent = path7.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }
    for (const dir of dirsToCheck) {
      for (const docName of ["AGENTS.md", "GEMINI.md"]) {
        const p = path7.join(dir, docName);
        pushUnique(
          projectRules,
          buildRuleItem({
            filePath: p,
            relPath: path7.relative(resolvedWs, p) || docName,
            scope: "project",
            kind: "directory_doc",
            editable: true,
            deletable: false
          })
        );
      }
      for (const dotDir of [".agents", ".agent"]) {
        const rulesDir = path7.join(dir, dotDir, "rules");
        if (fs7.existsSync(rulesDir)) {
          try {
            const entries = fs7.readdirSync(rulesDir, { withFileTypes: true }).sort(
              (a, b) => a.name.localeCompare(b.name)
            );
            for (const ent of entries) {
              if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".md")) continue;
              const p = path7.join(rulesDir, ent.name);
              pushUnique(
                projectRules,
                buildRuleItem({
                  filePath: p,
                  relPath: path7.relative(resolvedWs, p) || `${dotDir}/rules/${ent.name}`,
                  scope: "project",
                  kind: "rules_dir",
                  editable: true,
                  deletable: true
                })
              );
            }
          } catch {
          }
        }
      }
    }
  }
  const home = getHomeDir();
  const geminiRoot = path7.join(home, ".gemini");
  const geminiConfig = getGeminiConfigDir();
  for (const docName of ["AGENTS.md", "GEMINI.md"]) {
    const p1 = path7.join(geminiRoot, docName);
    pushUnique(
      globalRules,
      buildRuleItem({
        filePath: p1,
        relPath: `~/.gemini/${docName}`,
        scope: "global",
        kind: "directory_doc",
        editable: true,
        deletable: false
      })
    );
    const p2 = path7.join(geminiConfig, docName);
    pushUnique(
      globalRules,
      buildRuleItem({
        filePath: p2,
        relPath: `~/.gemini/config/${docName}`,
        scope: "global",
        kind: "directory_doc",
        editable: true,
        deletable: false
      })
    );
  }
  const globalRulesDir = path7.join(geminiConfig, "rules");
  if (fs7.existsSync(globalRulesDir)) {
    try {
      const entries = fs7.readdirSync(globalRulesDir, { withFileTypes: true }).sort(
        (a, b) => a.name.localeCompare(b.name)
      );
      for (const ent of entries) {
        if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".md")) continue;
        const p = path7.join(globalRulesDir, ent.name);
        pushUnique(
          globalRules,
          buildRuleItem({
            filePath: p,
            relPath: `~/.gemini/config/rules/${ent.name}`,
            scope: "global",
            kind: "rules_dir",
            editable: true,
            deletable: true
          })
        );
      }
    } catch {
    }
  }
  const disabledPlugins = readHostConfigDisabledPlugins();
  const pluginsRoot = path7.join(geminiConfig, "plugins");
  if (fs7.existsSync(pluginsRoot)) {
    try {
      for (const pd of fs7.readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory() && !pd.isSymbolicLink()) continue;
        if (disabledPlugins.has(pd.name)) continue;
        const rulePath = path7.join(pluginsRoot, pd.name, "rules", "AGENTS.md");
        pushUnique(
          pluginRules,
          buildRuleItem({
            filePath: rulePath,
            relPath: `plugins/${pd.name}/rules/AGENTS.md`,
            scope: "plugin",
            kind: "plugin_rule",
            editable: false,
            deletable: false,
            pluginName: pd.name
          })
        );
      }
    } catch {
    }
  }
  const all = [...projectRules, ...globalRules, ...pluginRules];
  const totalBytes = all.reduce((sum, r) => sum + r.sizeBytes, 0);
  const totalEstimatedTokens = all.reduce((sum, r) => sum + r.estimatedTokens, 0);
  const budgetPct = Math.min(100, Math.round(totalEstimatedTokens / RULE_AGGREGATE_TOKEN_BUDGET * 1e3) / 10);
  return {
    workspacePath: resolvedWs,
    projectRules,
    globalRules,
    pluginRules,
    totalBytes,
    totalEstimatedTokens,
    budgetLimitTokens: RULE_AGGREGATE_TOKEN_BUDGET,
    budgetPct,
    overBudget: totalEstimatedTokens > RULE_AGGREGATE_TOKEN_BUDGET
  };
}
function canonicalizeWithAncestors(inputPath) {
  let cur = path7.resolve(inputPath);
  const tail = [];
  while (!fs7.existsSync(cur)) {
    const parent = path7.dirname(cur);
    if (!parent || parent === cur) break;
    tail.unshift(path7.basename(cur));
    cur = parent;
  }
  const base = fs7.existsSync(cur) ? canonicalizePath(cur) : cur;
  return tail.length > 0 ? path7.join(base, ...tail) : base;
}
function assertInsideRoot(rootDir, candidate) {
  const r = canonicalizeWithAncestors(rootDir);
  const t = canonicalizeWithAncestors(candidate);
  const rel = process.platform === "win32" ? path7.relative(r.toLowerCase(), t.toLowerCase()) : path7.relative(r, t);
  if (rel.startsWith("..") || path7.isAbsolute(rel)) {
    throw new Error(`Security block: path outside allowed scope (${candidate})`);
  }
  return t;
}
function saveNativeRule(input) {
  const body = (input.content || "").trimEnd();
  if (!body.trim()) {
    return { ok: false, message: "Rule content cannot be empty" };
  }
  const geminiConfig = getGeminiConfigDir();
  const home = getHomeDir();
  if (input.targetPath && fs7.existsSync(input.targetPath)) {
    const resolved = path7.resolve(input.targetPath);
    const allowedRoots = [];
    if (input.scope === "project") {
      if (!input.workspacePath?.trim()) {
        return { ok: false, message: "Bind a workspace directory before editing project rules" };
      }
      const ws = canonicalizePath(input.workspacePath);
      const gitRoot = detectGitRoot(ws);
      allowedRoots.push(gitRoot || ws);
    } else {
      allowedRoots.push(path7.join(home, ".gemini"));
      allowedRoots.push(geminiConfig);
    }
    const inside = allowedRoots.some((root) => {
      try {
        assertInsideRoot(root, resolved);
        return true;
      } catch {
        return false;
      }
    });
    if (!inside) {
      return { ok: false, message: `Refused to write outside allowed path: ${resolved}` };
    }
    atomicWriteTextSync(resolved, body + "\n");
    return { ok: true, filePath: resolved, message: `Saved rule ${path7.basename(resolved)}` };
  }
  const slug = slugifyRuleName(input.fileName || "custom-rule");
  let baseDir;
  if (input.scope === "project") {
    if (!input.workspacePath?.trim()) {
      return { ok: false, message: "Creating a project rule requires an active workspace path" };
    }
    baseDir = path7.join(canonicalizePath(input.workspacePath), ".agents", "rules");
  } else {
    baseDir = path7.join(geminiConfig, "rules");
  }
  const dest = assertInsideRoot(baseDir, path7.join(baseDir, `${slug}.md`));
  fs7.mkdirSync(baseDir, { recursive: true });
  atomicWriteTextSync(dest, body + "\n");
  return {
    ok: true,
    filePath: dest,
    message: `Saved to ${input.scope === "project" ? "project" : "global"} native rules (${path7.basename(dest)})`
  };
}
function deleteNativeRule(input) {
  const target = path7.resolve(input.filePath);
  if (!fs7.existsSync(target)) {
    return { ok: false, message: "Target rule file not found" };
  }
  const allowedDir = input.scope === "project" ? input.workspacePath?.trim() ? path7.join(canonicalizePath(input.workspacePath), ".agents", "rules") : null : path7.join(getGeminiConfigDir(), "rules");
  if (!allowedDir) {
    return { ok: false, message: "Workspace path missing; cannot verify rule ownership" };
  }
  let resolvedTarget;
  try {
    resolvedTarget = assertInsideRoot(allowedDir, target);
  } catch {
    return {
      ok: false,
      message: "Only standalone rule files under .agents/rules/*.md or ~/.gemini/config/rules/*.md can be deleted; root AGENTS.md is protected."
    };
  }
  fs7.rmSync(resolvedTarget, { force: true });
  return { ok: true, message: `Deleted rule ${path7.basename(target)}` };
}
function migrateNativeRuleScope(input) {
  if (input.fromScope === input.toScope) {
    return { ok: false, message: "Source and target scopes are identical" };
  }
  if (!fs7.existsSync(input.filePath)) {
    return { ok: false, message: `Source file not found: ${input.filePath}` };
  }
  const content = fs7.readFileSync(input.filePath, "utf8");
  const baseName = path7.basename(input.filePath, ".md");
  const fileName = baseName.toUpperCase() === "AGENTS" || baseName.toUpperCase() === "GEMINI" ? `${input.fromScope}-rules` : baseName;
  const saved = saveNativeRule({
    scope: input.toScope,
    fileName,
    content,
    workspacePath: input.workspacePath
  });
  if (!saved.ok) return saved;
  let removedSrc = false;
  if (input.move) {
    const del = deleteNativeRule({
      scope: input.fromScope,
      filePath: input.filePath,
      workspacePath: input.workspacePath
    });
    removedSrc = del.ok;
  }
  return {
    ok: true,
    destPath: saved.filePath,
    message: `${removedSrc ? "Moved" : "Copied"} native rule to ${input.toScope === "project" ? "project (.agents/rules)" : "global (~/.gemini/config/rules)"}`
  };
}
function exportMemoryEntryToNativeRule(dataDir, input) {
  const projectMeta = input.projectMeta || (input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null);
  const { entries } = readTrackEntries(input.track, dataDir, { projectMeta });
  const entry = entries.find((e) => e.id === input.entryId);
  if (!entry) {
    return { ok: false, message: `Memory [${input.entryId}] not found in ${input.track} track` };
  }
  const slug = slugifyRuleName(input.ruleSlug || `mh-${input.track}-${entry.id}`);
  const title = entry.summary || `Memory Rule (${entry.id})`;
  const md = [
    `# ${title}`,
    "",
    entry.branches?.length ? `> Branches: ${entry.branches.join(", ")}` : "",
    entry.body.trim()
  ].filter((l, idx, arr) => l !== "" || idx > 0 && arr[idx - 1] !== "").join("\n");
  return saveNativeRule({
    scope: input.targetScope,
    fileName: slug,
    content: md,
    workspacePath: input.workspacePath
  });
}
function importNativeRuleToCleanMemory(dataDir, input) {
  if (!fs7.existsSync(input.filePath)) {
    return { ok: false, message: `Rule file not found: ${input.filePath}` };
  }
  const raw = fs7.readFileSync(input.filePath, "utf8").trim();
  if (!raw) return { ok: false, message: "Rule file content is empty" };
  const firstHeading = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() || path7.basename(input.filePath, ".md");
  const added = addTrackEntry(input.targetTrack, dataDir, {
    content: raw,
    summary: firstHeading.slice(0, 120),
    workspacePath: input.targetTrack === "key" ? input.workspacePath : null
  });
  let removed = false;
  if (input.removeRuleFile) {
    const scope = input.filePath.includes(".agents") ? "project" : "global";
    removed = deleteNativeRule({
      scope,
      filePath: input.filePath,
      workspacePath: input.workspacePath
    }).ok;
  }
  return {
    ok: true,
    entryId: added.entry.id,
    message: `Imported native rule into clean memory (${input.targetTrack.toUpperCase()} [${added.entry.id}])${removed ? " and removed original rule file" : ""}`
  };
}

// src/core/session-follower.ts
import { spawn } from "node:child_process";
import fs8 from "node:fs";
import path8 from "node:path";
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
function isTopLevelTranscript(transcriptPath) {
  if (!transcriptPath || !fs8.existsSync(transcriptPath)) {
    return { topLevel: false, firstUserContent: "", workspaceHint: "", firstModel: "" };
  }
  let fd = null;
  try {
    fd = fs8.openSync(transcriptPath, "r");
    const buf = Buffer.alloc(196 * 1024);
    const bytesRead = fs8.readSync(fd, buf, 0, buf.length, 0);
    const slice = buf.subarray(0, bytesRead).toString("utf8");
    const lines = slice.split(/\r?\n/).slice(0, 18).filter(Boolean);
    let sawUserInput = false;
    let hasUserRequestOrSummary = false;
    let firstUserContent = "";
    let workspaceHint = "";
    let firstModel = "";
    for (const line of lines) {
      try {
        const obj = JSON.parse(line);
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
      }
    }
    const topLevel = !sawUserInput ? false : hasUserRequestOrSummary;
    return { topLevel, firstUserContent, workspaceHint, firstModel };
  } catch {
    return { topLevel: false, firstUserContent: "", workspaceHint: "", firstModel: "" };
  } finally {
    if (fd !== null) {
      try {
        fs8.closeSync(fd);
      } catch {
      }
    }
  }
}
function extractWorkspaceFromText(text) {
  if (!text) return "";
  const patterns = [
    /\[Memory Harness Context\]\s*[\r\n]+Project:\s*[^\r\n(]+\(([A-Za-z]:[^\r\n)]+|\/[^\r\n)]+)\)/,
    /Workspace:\s*([A-Za-z]:[^\r\n]+|\/[^\r\n]+)/,
    /Command Working Directory:\s*([A-Za-z]:[^\r\n]+|\/[^\r\n]+)/,
    /Active Workspaces:\s*(?:\r?\n)+\s*-\s*([A-Za-z]:[^\r\n]+|\/[^\r\n]+)/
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
function resolveWorkspaceForConversation(conversationId, dataDir) {
  if (!conversationId) return null;
  const safe = conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const sessionFile = path8.join(dataDir, "sessions", `${safe}.json`);
  const sess = readJsonSafeSync(sessionFile, null);
  if (sess?.workspacePath?.trim()) {
    return canonicalizePath(sess.workspacePath);
  }
  const active = readJsonSafeSync(
    path8.join(dataDir, "active_session.json"),
    null
  );
  if (active && active.conversationId === conversationId && active.workspacePath?.trim()) {
    return canonicalizePath(active.workspacePath);
  }
  const tp = path8.join(getBrainRoot(), conversationId, ".system_generated", "logs", "transcript.jsonl");
  if (fs8.existsSync(tp)) {
    const info = isTopLevelTranscript(tp);
    if (info.workspaceHint) {
      return canonicalizePath(info.workspaceHint);
    }
  }
  return null;
}
var mockFocusedWindowTitle = void 0;
var watcherProc = null;
var watcherIdleTimer = null;
var cachedWindowCaption = { title: "", updatedAt: 0 };
var exitHookRegistered = false;
function stopWindowTitleWatcher() {
  if (watcherIdleTimer) {
    clearTimeout(watcherIdleTimer);
    watcherIdleTimer = null;
  }
  if (watcherProc) {
    try {
      watcherProc.kill();
    } catch {
    }
    watcherProc = null;
  }
}
function touchWindowTitleWatcher() {
  if (mockFocusedWindowTitle !== void 0) return;
  if (process.platform !== "win32") return;
  if (process.env.ANTIGRAVITY_NO_WINDOW_WATCHER === "1") return;
  if (watcherIdleTimer) clearTimeout(watcherIdleTimer);
  watcherIdleTimer = setTimeout(() => {
    stopWindowTitleWatcher();
  }, 3e4);
  if (typeof watcherIdleTimer.unref === "function") watcherIdleTimer.unref();
  if (watcherProc && !watcherProc.killed) return;
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once("exit", () => stopWindowTitleWatcher());
  }
  const psScript = [
    "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
    `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; using System.Text; public static class AgyWinProbe { [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid); [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int count); }' -ErrorAction SilentlyContinue`,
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
    "}"
  ].join("; ");
  try {
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", psScript],
      {
        stdio: ["ignore", "pipe", "ignore"],
        windowsHide: true
      }
    );
    watcherProc = child;
    let buf = "";
    child.stdout?.on("data", (chunk) => {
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
  }
}
async function primeWindowTitleOnce(maxWaitMs = 260) {
  touchWindowTitleWatcher();
  if (mockFocusedWindowTitle !== void 0 || cachedWindowCaption.updatedAt > 0) return;
  if (process.platform !== "win32" || process.env.ANTIGRAVITY_NO_WINDOW_WATCHER === "1") return;
  await new Promise((resolve) => {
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
function getFocusedAntigravityTitle() {
  if (mockFocusedWindowTitle !== void 0) return mockFocusedWindowTitle;
  if (cachedWindowCaption.updatedAt > 0 && Date.now() - cachedWindowCaption.updatedAt < 15e3) {
    return cachedWindowCaption.title || null;
  }
  return null;
}
function normalizeWindowCaption(raw) {
  let s = (raw || "").replace(/[\u200e\u200f\u202a-\u202e]/g, "").replace(/\s+/g, " ").trim();
  s = s.replace(/\s*[-—|]\s*Antigravity(?:\s+2\.0)?$/i, "").trim();
  const generic = /* @__PURE__ */ new Set(["", "antigravity", "welcome", "settings", "getting started"]);
  if (generic.has(s.toLowerCase())) {
    return { clean: "", isTruncatedPrefix: false };
  }
  const isTruncatedPrefix = /(\.\.\.|…)$/.test(s);
  const clean = s.replace(/(?:\.\.\.|…)+$/, "").trim();
  return { clean, isTruncatedPrefix };
}
var lsCache = {
  fetchedAt: 0,
  entries: null
};
var lastMetaPersistAt = 0;
function readLsEndpoint(dataDir) {
  const active = readJsonSafeSync(
    path8.join(dataDir, "active_session.json"),
    null
  );
  const hint = readJsonSafeSync(
    path8.join(dataDir, "ls_endpoint.json"),
    null
  );
  const lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || active?.lsAddress?.trim() || hint?.lsAddress?.trim() || "";
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || active?.csrfToken?.trim() || hint?.csrfToken?.trim() || "";
  if (!lsAddress) return null;
  return { lsAddress, csrfToken };
}
async function queryLanguageServerConversations(dataDir) {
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
          ...ep.csrfToken ? {
            "x-antigravity-csrf-token": ep.csrfToken,
            "x-codeium-csrf-token": ep.csrfToken
          } : {}
        },
        body: JSON.stringify({ pageSize: 40, includeArchived: false }),
        signal: AbortSignal.timeout(900)
      }
    );
    if (!resp.ok) {
      lsCache = { fetchedAt: now, entries: null };
      return null;
    }
    const payload = await resp.json();
    if (!Array.isArray(payload.conversations)) {
      lsCache = { fetchedAt: now, entries: null };
      return null;
    }
    const entries = payload.conversations.filter((c) => Boolean(c.id)).map((c) => ({
      id: c.id,
      title: c.annotations?.title?.trim() || void 0,
      projectId: c.metadata?.projectId?.trim() || void 0,
      runState: c.state?.runState || void 0,
      updateTimeMs: c.state?.updateTime ? Date.parse(c.state.updateTime) : void 0
    }));
    lsCache = { fetchedAt: now, entries };
    if (now - lastMetaPersistAt > 1e4 && entries.length > 0) {
      lastMetaPersistAt = now;
      const metaPath = path8.join(dataDir, "conversations_meta.json");
      const existing = readJsonSafeSync(metaPath, {});
      const map = { ...existing.map || {} };
      for (const item of entries) {
        if (item.title) {
          map[item.id] = {
            ...map[item.id] || {},
            title: item.title,
            projectId: item.projectId,
            updateTimeMs: item.updateTimeMs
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
async function listCleanTopLevelSessions(dataDir, limit = 25, filterWorkspacePath) {
  const brainRoot = getBrainRoot();
  if (!fs8.existsSync(brainRoot)) return [];
  const [lsList] = await Promise.all([queryLanguageServerConversations(dataDir)]);
  const lsMap = new Map((lsList || []).map((e) => [e.id, e]));
  const metaCache = readJsonSafeSync(
    path8.join(dataDir, "conversations_meta.json"),
    {}
  ).map || {};
  const recordedMap = new Map(
    listRecordedSessions(dataDir).map((s) => [s.conversationId, s])
  );
  const candidates = [];
  for (const ent of fs8.readdirSync(brainRoot, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue;
    const tp = path8.join(brainRoot, ent.name, ".system_generated", "logs", "transcript.jsonl");
    if (!fs8.existsSync(tp)) continue;
    try {
      const st = fs8.statSync(tp);
      candidates.push({ id: ent.name, tp, mtimeMs: st.mtimeMs });
    } catch {
    }
  }
  candidates.sort((a, b) => b.mtimeMs - a.mtimeMs);
  const filterCanon = filterWorkspacePath ? canonicalizePath(filterWorkspacePath) : null;
  const out = [];
  for (const item of candidates.slice(0, 120)) {
    const head = isTopLevelTranscript(item.tp);
    if (!head.topLevel) continue;
    const sess = recordedMap.get(item.id);
    const ls = lsMap.get(item.id);
    const cached = metaCache[item.id];
    const ws = sess?.workspacePath || cached?.workspacePath || head.workspaceHint || "";
    let wsCanon = "";
    if (ws) {
      try {
        wsCanon = canonicalizePath(ws);
      } catch {
        wsCanon = ws;
      }
    }
    if (filterCanon && wsCanon && wsCanon !== filterCanon) continue;
    const promptTitle = head.firstUserContent ? extractTitleFromFirstPrompt(head.firstUserContent, item.id) : item.id.slice(0, 8);
    const title = ls?.title || sess?.title || cached?.title || promptTitle;
    const updatedMs = Math.max(item.mtimeMs, ls?.updateTimeMs || 0);
    const projectName = sess?.projectName || (wsCanon ? path8.basename(wsCanon) : void 0) || (ls?.projectId && ls.projectId !== "outside-of-project" ? ls.projectId : void 0);
    out.push({
      conversationId: item.id,
      title,
      promptTitle,
      workspacePath: wsCanon || void 0,
      projectName,
      projectId: sess?.projectId || ls?.projectId,
      updatedAtMs: updatedMs,
      updatedAtIso: new Date(updatedMs).toISOString(),
      model: head.firstModel || void 0,
      isSubagent: false,
      isRunning: ls?.runState === "RUN_STATE_RUNNING"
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
function matchSessionByWindowCaption(caption, sessions) {
  const { clean, isTruncatedPrefix } = normalizeWindowCaption(caption);
  if (!clean) return null;
  const normQuery = clean.toLowerCase();
  const exact = sessions.find(
    (s) => s.title.toLowerCase().trim() === normQuery || s.promptTitle && s.promptTitle.toLowerCase().trim() === normQuery
  );
  if (exact) return exact;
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
      return prefixMatches[0];
    }
  }
  if (normQuery.length >= 8) {
    const loose = sessions.find(
      (s) => s.title.toLowerCase().trim().startsWith(normQuery)
    );
    if (loose) return loose;
  }
  return null;
}
async function resolveFocusedConversation(dataDir, opts) {
  if (opts?.enableWindowWatcher) {
    touchWindowTitleWatcher();
  }
  const recentSessions = await listCleanTopLevelSessions(dataDir, 24);
  const activeTracker = readJsonSafeSync(
    path8.join(dataDir, "active_session.json"),
    null
  );
  const brainRoot = getBrainRoot();
  const pinned = opts?.pinnedConvId?.trim();
  const forceFollow = opts?.followActive !== false;
  if (pinned && !forceFollow) {
    const match = recentSessions.find((s) => s.conversationId === pinned);
    const ws = match?.workspacePath || resolveWorkspaceForConversation(pinned, dataDir) || opts?.preferredWorkspacePath || null;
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
      recentSessions
    };
  }
  const winTitle = getFocusedAntigravityTitle();
  if (winTitle) {
    const winMatch = matchSessionByWindowCaption(winTitle, recentSessions);
    if (winMatch) {
      const ws = winMatch.workspacePath || resolveWorkspaceForConversation(winMatch.conversationId, dataDir) || opts?.preferredWorkspacePath || null;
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
        recentSessions
      };
    }
  }
  const runningSess = recentSessions.find((s) => s.isRunning);
  if (runningSess) {
    const ws = runningSess.workspacePath || resolveWorkspaceForConversation(runningSess.conversationId, dataDir) || opts?.preferredWorkspacePath || null;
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
      recentSessions
    };
  }
  const newestTranscript = recentSessions[0] || null;
  const trackerValid = Boolean(activeTracker?.conversationId) && fs8.existsSync(
    path8.join(
      brainRoot,
      activeTracker.conversationId,
      ".system_generated",
      "logs",
      "transcript.jsonl"
    )
  );
  if (trackerValid && (!newestTranscript || (activeTracker.updatedAt || 0) >= newestTranscript.updatedAtMs - 1500)) {
    const cid = activeTracker.conversationId;
    const match = recentSessions.find((s) => s.conversationId === cid);
    const ws = activeTracker.workspacePath || match?.workspacePath || resolveWorkspaceForConversation(cid, dataDir) || opts?.preferredWorkspacePath || null;
    const projectMeta = ws ? resolveProjectIdentity(ws, dataDir) : null;
    return {
      activeConvId: cid,
      activeConvTitle: activeTracker.title || match?.title || cid.slice(0, 8),
      currentSessionConvId: cid,
      isRunning: Boolean(activeTracker.isRunning),
      workspacePath: projectMeta?.path || ws,
      projectMeta,
      matchSource: "active_hook",
      focusedWindowTitle: winTitle,
      recentSessions
    };
  }
  if (newestTranscript) {
    const ws = newestTranscript.workspacePath || resolveWorkspaceForConversation(newestTranscript.conversationId, dataDir) || opts?.preferredWorkspacePath || null;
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
      recentSessions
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
    recentSessions: []
  };
}

// src/core/skill-manager.ts
import fs9 from "node:fs";
import path9 from "node:path";
var SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
var MAX_SKILL_TEXT_BYTES = 512 * 1024;
function isValidSkillName(name) {
  return SKILL_NAME_RE.test(name);
}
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
function copyDirCrossDeviceSafe(src, dest) {
  fs9.mkdirSync(path9.dirname(dest), { recursive: true });
  try {
    fs9.renameSync(src, dest);
  } catch (err) {
    const code = err?.code;
    if (code === "EXDEV" || code === "EPERM" || code === "EEXIST") {
      fs9.cpSync(src, dest, { recursive: true, force: true });
      fs9.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}
function getSkillRoots(dataDir, workspacePath) {
  const geminiConfig = getGeminiConfigDir();
  const home = getHomeDir();
  return {
    pendingDir: path9.join(dataDir, "pending-skills"),
    projectActiveDir: workspacePath ? path9.join(workspacePath, ".agents", "skills") : null,
    projectDisabledDir: workspacePath ? path9.join(workspacePath, ".agents", ".skills-disabled") : null,
    globalActiveDir: path9.join(geminiConfig, "skills"),
    globalDisabledDir: path9.join(geminiConfig, ".skills-disabled"),
    pluginsRoot: path9.join(geminiConfig, "plugins"),
    builtinPluginsRoot: path9.join(home, ".gemini", "antigravity", "builtin", "plugins"),
    builtinSkillsRoot: path9.join(home, ".gemini", "antigravity", "builtin", "skills")
  };
}
function scanSkillDir(dir, scope, enabled, editable, migratable, pluginName) {
  if (!dir || !fs9.existsSync(dir)) return [];
  const out = [];
  let entries = [];
  try {
    entries = fs9.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of entries) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    const skillDir = path9.join(dir, ent.name);
    const skillFile = path9.join(skillDir, "SKILL.md");
    if (!fs9.existsSync(skillFile)) continue;
    try {
      const content = fs9.readFileSync(skillFile, "utf8");
      const parsed = parseSkillFrontmatter(content);
      const name = parsed?.name || ent.name;
      const meta = scope === "pending" ? readJsonSafeSync(path9.join(skillDir, ".harness-meta.json"), {}) : {};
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
    path9.join(getGeminiConfigDir(), "config.json"),
    null
  );
  const disabledPlugins = /* @__PURE__ */ new Set();
  if (cfg?.plugins && typeof cfg.plugins === "object") {
    for (const [k, v] of Object.entries(cfg.plugins)) {
      if (v && v.enabled === false) disabledPlugins.add(k);
    }
  }
  if (fs9.existsSync(roots.pluginsRoot)) {
    try {
      for (const pd of fs9.readdirSync(roots.pluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory() && !pd.isSymbolicLink()) continue;
        if (disabledPlugins.has(pd.name)) continue;
        all.push(
          ...scanSkillDir(
            path9.join(roots.pluginsRoot, pd.name, "skills"),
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
  if (fs9.existsSync(roots.builtinPluginsRoot)) {
    try {
      for (const pd of fs9.readdirSync(roots.builtinPluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory()) continue;
        all.push(
          ...scanSkillDir(
            path9.join(roots.builtinPluginsRoot, pd.name, "skills"),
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
function createPendingSkill(dataDir, input) {
  const name = input.name.trim();
  if (!isValidSkillName(name)) {
    return { ok: false, message: `Invalid skill name '${name}': must be lowercase kebab-case` };
  }
  const parsed = parseSkillFrontmatter(input.content);
  if (!parsed || parsed.name !== name) {
    return {
      ok: false,
      message: `SKILL.md must include YAML frontmatter with matching name: ${name} and non-empty description`
    };
  }
  const targetScope = input.targetScope || (input.workspacePath ? "project" : "global");
  const skillDir = path9.join(dataDir, "pending-skills", name);
  fs9.mkdirSync(skillDir, { recursive: true });
  atomicWriteTextSync(path9.join(skillDir, "SKILL.md"), input.content.trimEnd() + "\n");
  atomicWriteJsonSync(path9.join(skillDir, ".harness-meta.json"), {
    targetScope,
    projectPath: input.workspacePath || void 0,
    reason: input.reason || void 0,
    createdAt: (/* @__PURE__ */ new Date()).toISOString()
  });
  return {
    ok: true,
    skillDir,
    message: `Skill '${name}' queued for approval (target: ${targetScope})`
  };
}
function approvePendingSkill(dataDir, name, overrideScope, workspacePath) {
  if (!isValidSkillName(name)) {
    return { ok: false, message: `Invalid skill name: ${name}` };
  }
  const pendingDir = path9.join(dataDir, "pending-skills", name);
  if (!fs9.existsSync(path9.join(pendingDir, "SKILL.md"))) {
    return { ok: false, message: `Pending skill not found: ${name}` };
  }
  const meta = readJsonSafeSync(
    path9.join(pendingDir, ".harness-meta.json"),
    {}
  );
  const scope = overrideScope || meta.targetScope || "global";
  const effectiveWs = workspacePath || meta.projectPath;
  const roots = getSkillRoots(dataDir, effectiveWs);
  const baseDest = scope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!baseDest) {
    return { ok: false, message: "Cannot approve as project skill without a workspace path" };
  }
  const destDir = path9.join(baseDest, name);
  if (fs9.existsSync(path9.join(destDir, "SKILL.md"))) {
    return { ok: false, message: `Skill '${name}' already exists in ${scope} scope` };
  }
  try {
    fs9.rmSync(path9.join(pendingDir, ".harness-meta.json"), { force: true });
  } catch {
  }
  copyDirCrossDeviceSafe(pendingDir, destDir);
  return { ok: true, targetDir: destDir, message: `Approved '${name}' into ${scope} skills` };
}
function rejectPendingSkill(dataDir, name) {
  if (!isValidSkillName(name)) return { ok: false, message: "Invalid skill name" };
  const pendingDir = path9.join(dataDir, "pending-skills", name);
  if (!fs9.existsSync(pendingDir)) return { ok: false, message: `Pending skill not found: ${name}` };
  fs9.rmSync(pendingDir, { recursive: true, force: true });
  return { ok: true, message: `Rejected and removed pending skill '${name}'` };
}
function toggleSkillEnabled(dataDir, name, scope, enable, workspacePath) {
  if (!isValidSkillName(name)) return { ok: false, message: "Invalid skill name" };
  const roots = getSkillRoots(dataDir, workspacePath);
  const activeRoot = scope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  const disabledRoot = scope === "project" ? roots.projectDisabledDir : roots.globalDisabledDir;
  if (!activeRoot || !disabledRoot) {
    return { ok: false, message: "Missing workspace path for project skill toggle" };
  }
  const from = path9.join(enable ? disabledRoot : activeRoot, name);
  const to = path9.join(enable ? activeRoot : disabledRoot, name);
  if (!fs9.existsSync(from)) {
    if (fs9.existsSync(to)) {
      return { ok: true, message: `Skill '${name}' is already ${enable ? "enabled" : "disabled"}` };
    }
    return { ok: false, message: `Skill '${name}' not found in ${scope} scope` };
  }
  copyDirCrossDeviceSafe(from, to);
  return { ok: true, message: `${enable ? "Enabled" : "Disabled"} ${scope} skill '${name}'` };
}
function migrateSkillScope(dataDir, name, fromScope, toScope, workspacePath, move = false) {
  if (!isValidSkillName(name)) return { ok: false, message: "Invalid skill name" };
  if (fromScope === toScope) return { ok: false, message: "Source and target scopes are identical" };
  const roots = getSkillRoots(dataDir, workspacePath);
  const srcActive = fromScope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  const srcDisabled = fromScope === "project" ? roots.projectDisabledDir : roots.globalDisabledDir;
  const dstActive = toScope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!srcActive || !dstActive) {
    return { ok: false, message: "Project scope operation requires an active workspace path" };
  }
  const srcDir = fs9.existsSync(path9.join(srcActive, name)) ? path9.join(srcActive, name) : srcDisabled && fs9.existsSync(path9.join(srcDisabled, name)) ? path9.join(srcDisabled, name) : null;
  if (!srcDir) {
    return { ok: false, message: `Skill '${name}' not found in ${fromScope} scope` };
  }
  const dstDir = path9.join(dstActive, name);
  if (fs9.existsSync(dstDir)) {
    return { ok: false, message: `Skill '${name}' already exists in ${toScope} scope` };
  }
  if (move) {
    copyDirCrossDeviceSafe(srcDir, dstDir);
  } else {
    fs9.mkdirSync(dstActive, { recursive: true });
    fs9.cpSync(srcDir, dstDir, { recursive: true });
  }
  return {
    ok: true,
    destDir: dstDir,
    message: `${move ? "Moved" : "Copied"} '${name}' from ${fromScope} to ${toScope}`
  };
}
function createDirectSkill(dataDir, input) {
  const name = input.name.trim();
  if (!isValidSkillName(name)) {
    return {
      ok: false,
      message: `Invalid skill folder name '${name}': use lowercase letters, digits, and hyphens (kebab-case), e.g. release-check`
    };
  }
  const desc = (input.description || "").replace(/\s+/g, " ").trim();
  if (!desc) {
    return { ok: false, message: "Please provide a trigger description (the agent uses it to decide when to load this skill)" };
  }
  const roots = getSkillRoots(dataDir, input.workspacePath);
  const baseDir = input.scope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!baseDir) {
    return { ok: false, message: "Creating a project skill requires an active workspace directory." };
  }
  const skillDir = path9.join(baseDir, name);
  const disabledDir = input.scope === "project" && roots.projectDisabledDir ? path9.join(roots.projectDisabledDir, name) : input.scope === "global" ? path9.join(roots.globalDisabledDir, name) : "";
  if (fs9.existsSync(path9.join(skillDir, "SKILL.md")) || disabledDir && fs9.existsSync(disabledDir)) {
    return {
      ok: false,
      message: `A skill named '${name}' already exists in target scope`
    };
  }
  const cleanBody = input.body?.trim() || `# ${name}

## When to Use
- ${desc}

## Steps
1. Check prerequisites and target files first
2. Run the standard workflow and verify results
`;
  const skillMd = [
    "---",
    `name: ${name}`,
    "description: >-",
    `  ${desc}`,
    "---",
    "",
    cleanBody,
    ""
  ].join("\n");
  fs9.mkdirSync(skillDir, { recursive: true });
  const skillFile = path9.join(skillDir, "SKILL.md");
  atomicWriteTextSync(skillFile, skillMd);
  for (const extra of input.extraFiles || []) {
    if (!extra.relPath?.trim()) continue;
    const target = assertInsideSkillDir(skillDir, extra.relPath.trim());
    atomicWriteTextSync(target, extra.content || "");
  }
  return {
    ok: true,
    skillDir,
    skillFile,
    message: `Created ${input.scope === "project" ? "project (.agents/skills)" : "global (~/.gemini/config/skills)"} skill '${name}'`
  };
}
function deleteUserSkill(dataDir, input) {
  const name = input.name.trim();
  if (!isValidSkillName(name)) {
    return { ok: false, message: `Invalid skill name: ${name}` };
  }
  const roots = getSkillRoots(dataDir, input.workspacePath);
  const activeRoot = input.scope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  const disabledRoot = input.scope === "project" ? roots.projectDisabledDir : roots.globalDisabledDir;
  if (!activeRoot) {
    return { ok: false, message: "Workspace path missing; cannot locate project skills" };
  }
  const candidates = [path9.join(activeRoot, name)];
  if (disabledRoot) candidates.push(path9.join(disabledRoot, name));
  let deleted = false;
  for (const dir of candidates) {
    if (fs9.existsSync(dir)) {
      fs9.rmSync(dir, { recursive: true, force: true });
      deleted = true;
    }
  }
  if (!deleted) {
    return { ok: false, message: `Skill '${name}' not found` };
  }
  return {
    ok: true,
    message: `Deleted ${input.scope === "project" ? "project" : "global"} skill '${name}'`
  };
}
function forkSkillToScope(dataDir, input) {
  const finalName = (input.newName || input.name).trim();
  if (!isValidSkillName(finalName)) return { ok: false, message: `Invalid skill name: ${finalName}` };
  if (!input.sourceDirPath || !fs9.existsSync(path9.join(input.sourceDirPath, "SKILL.md"))) {
    return { ok: false, message: `Source skill directory not found: ${input.sourceDirPath}` };
  }
  const roots = getSkillRoots(dataDir, input.workspacePath);
  const baseDir = input.targetScope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!baseDir) {
    return { ok: false, message: "Bind an active project workspace path to fork as a project skill." };
  }
  const destDir = path9.join(baseDir, finalName);
  if (fs9.existsSync(destDir)) {
    return {
      ok: false,
      message: `A skill named '${finalName}' already exists in target scope`
    };
  }
  fs9.mkdirSync(baseDir, { recursive: true });
  fs9.cpSync(input.sourceDirPath, destDir, { recursive: true });
  return {
    ok: true,
    destDir,
    message: `Forked '${finalName}' to ${input.targetScope === "project" ? "project (.agents/skills)" : "global (~/.gemini/config/skills)"}`
  };
}
function manageSkillSubfile(skillDir, relPath, action, content = "") {
  const cleanRel = relPath.trim().replace(/^[/\\]+/, "").replace(/\\/g, "/");
  if (!cleanRel) {
    return { ok: false, relPath: cleanRel, message: "Filename cannot be empty" };
  }
  const target = assertInsideSkillDir(skillDir, cleanRel);
  if (action === "delete") {
    if (cleanRel === "SKILL.md") {
      return { ok: false, relPath: cleanRel, message: "Cannot delete main SKILL.md; delete the entire skill instead." };
    }
    if (fs9.existsSync(target)) {
      fs9.rmSync(target, { force: true });
      return { ok: true, relPath: cleanRel, message: `Deleted subfile ${cleanRel}` };
    }
    return { ok: false, relPath: cleanRel, message: `Subfile ${cleanRel} not found` };
  }
  writeSkillTextFile(skillDir, cleanRel, content);
  return { ok: true, relPath: cleanRel, message: `Saved ${cleanRel}` };
}
function assertInsideSkillDir(skillDir, relPath) {
  const root = path9.resolve(skillDir);
  const target = path9.resolve(root, relPath || ".");
  const rel = path9.relative(root, target);
  if (rel.startsWith("..") || path9.isAbsolute(rel)) {
    throw new Error(`Path traversal blocked: ${relPath}`);
  }
  return target;
}
function listSkillFilesTree(skillDir) {
  if (!fs9.existsSync(skillDir)) return [];
  const files = [];
  const walk = (cur, prefix) => {
    for (const ent of fs9.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === ".harness-meta.json" || ent.name === "node_modules") continue;
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(path9.join(cur, ent.name), rel);
      } else {
        files.push(rel);
      }
    }
  };
  walk(skillDir, "");
  return files.sort();
}
function readSkillTextFile(skillDir, relPath = "SKILL.md") {
  const target = assertInsideSkillDir(skillDir, relPath);
  const stat = fs9.statSync(target);
  if (stat.size > MAX_SKILL_TEXT_BYTES) {
    throw new Error(`File exceeds ${MAX_SKILL_TEXT_BYTES} byte limit`);
  }
  return fs9.readFileSync(target, "utf8");
}
function writeSkillTextFile(skillDir, relPath, content) {
  const target = assertInsideSkillDir(skillDir, relPath);
  if (Buffer.byteLength(content, "utf8") > MAX_SKILL_TEXT_BYTES) {
    throw new Error(`Content exceeds ${MAX_SKILL_TEXT_BYTES} byte limit`);
  }
  if (path9.basename(target) === "SKILL.md") {
    const parsed = parseSkillFrontmatter(content);
    if (!parsed) {
      throw new Error("SKILL.md must keep valid YAML frontmatter with name and description");
    }
  }
  atomicWriteTextSync(target, content);
}

// src/core/translator.ts
import crypto3 from "node:crypto";
import path10 from "node:path";
var MAX_CACHE_ENTRIES = 600;
var MAX_INPUT_CHARS = 12e3;
var CHUNK_CHAR_LIMIT = 2400;
function getCachePath(dataDir) {
  return path10.join(dataDir, "translations_cache.json");
}
function makeCacheKey(text, targetLang, providerKey) {
  return crypto3.createHash("sha256").update(`${providerKey}::${targetLang}::${text}`).digest("hex").slice(0, 24);
}
function splitIntoChunks(text, limit = CHUNK_CHAR_LIMIT) {
  if (text.length <= limit) return [text];
  const chunks = [];
  const paragraphs = text.split(/(\r?\n){2,}/);
  let current = "";
  const pushCurrent = () => {
    if (current) {
      chunks.push(current);
      current = "";
    }
  };
  for (const part of paragraphs) {
    if (!part) continue;
    if (current.length + part.length <= limit) {
      current += part;
      continue;
    }
    pushCurrent();
    if (part.length <= limit) {
      current = part;
      continue;
    }
    const lines = part.split(/(\r?\n)/);
    for (const line of lines) {
      if (current.length + line.length <= limit) {
        current += line;
      } else if (line.length <= limit) {
        pushCurrent();
        current = line;
      } else {
        pushCurrent();
        for (let i = 0; i < line.length; i += limit) {
          chunks.push(line.slice(i, i + limit));
        }
      }
    }
  }
  pushCurrent();
  return chunks.length > 0 ? chunks : [text.slice(0, limit)];
}
async function translateViaGoogleGtx(chunk, targetLang) {
  const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(chunk)}`;
  const resp = await fetch(url, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(6500)
  });
  if (!resp.ok) {
    throw new Error(`Translation HTTP ${resp.status}`);
  }
  const data = await resp.json();
  if (!Array.isArray(data) || !Array.isArray(data[0])) {
    throw new Error("Unexpected translation response format");
  }
  return data[0].map((seg) => Array.isArray(seg) && typeof seg[0] === "string" ? seg[0] : "").join("");
}
async function translateViaCustomEndpoint(text, targetLang, endpoint, apiKey, model) {
  const cleanBase = endpoint.replace(/\/+$/, "");
  const url = cleanBase.endsWith("/chat/completions") ? cleanBase : `${cleanBase}/chat/completions`;
  const langLabel = targetLang === "en" ? "English" : "Simplified Chinese (\u7B80\u4F53\u4E2D\u6587)";
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const resp = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: model || "gpt-4o-mini",
      temperature: 0.1,
      messages: [
        {
          role: "system",
          content: `Translate the technical developer text accurately into ${langLabel}. Preserve code identifiers, file paths, Markdown formatting, and CLI flags verbatim. Output only the translation.`
        },
        { role: "user", content: text }
      ]
    }),
    signal: AbortSignal.timeout(15e3)
  });
  if (!resp.ok) {
    throw new Error(`Custom translation HTTP ${resp.status}`);
  }
  const json = await resp.json();
  const out = json.choices?.[0]?.message?.content?.trim();
  if (!out) throw new Error("Empty response from custom translation endpoint");
  return out;
}
async function translateText(rawText, dataDir, opts) {
  const targetLang = opts?.targetLang || "zh-CN";
  const trimmed = rawText.trim();
  if (!trimmed) {
    return { ok: true, translated: "", cached: true, provider: "passthrough" };
  }
  const truncatedSuffix = trimmed.length > MAX_INPUT_CHARS ? "\n\n...(text too long; translated first 12,000 characters)" : "";
  const clipped = trimmed.slice(0, MAX_INPUT_CHARS);
  const settings = loadSettings(dataDir);
  const useCustom = Boolean(settings.translationEndpoint);
  const providerKey = useCustom ? `custom:${settings.translationModel}` : "builtin";
  const cacheKey = makeCacheKey(clipped, targetLang, providerKey);
  const cachePath = getCachePath(dataDir);
  const cache = readJsonSafeSync(cachePath, { entries: {} });
  if (!cache.entries || typeof cache.entries !== "object") cache.entries = {};
  const hit = cache.entries[cacheKey];
  if (hit && typeof hit.text === "string" && hit.text) {
    return {
      ok: true,
      translated: hit.text + truncatedSuffix,
      cached: true,
      provider: useCustom ? "custom" : "builtin"
    };
  }
  try {
    let translated = "";
    if (useCustom) {
      translated = await translateViaCustomEndpoint(
        clipped,
        targetLang,
        settings.translationEndpoint,
        settings.translationApiKey,
        settings.translationModel
      );
    } else {
      const chunks = splitIntoChunks(clipped);
      const parts = [];
      for (const chunk of chunks) {
        parts.push(await translateViaGoogleGtx(chunk, targetLang));
      }
      translated = parts.join("");
    }
    cache.entries[cacheKey] = { text: translated, updatedAt: Date.now() };
    const keys = Object.keys(cache.entries);
    if (keys.length > MAX_CACHE_ENTRIES) {
      keys.sort((a, b) => (cache.entries[a]?.updatedAt || 0) - (cache.entries[b]?.updatedAt || 0)).slice(0, keys.length - MAX_CACHE_ENTRIES).forEach((k) => {
        delete cache.entries[k];
      });
    }
    atomicWriteJsonSync(cachePath, cache);
    return {
      ok: true,
      translated: translated + truncatedSuffix,
      cached: false,
      provider: useCustom ? "custom" : "builtin"
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      translated: "",
      cached: false,
      provider: useCustom ? "custom" : "builtin",
      error: `Translation service temporarily unavailable (${msg}); configure a custom endpoint in Settings or check your network.`
    };
  }
}

// src/trace/trajectory.ts
import crypto4 from "node:crypto";
import fs10 from "node:fs";
import path11 from "node:path";
import readline from "node:readline";
var UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
function loadHookTimings(dataDir, conversationId) {
  const safeCid = conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  const file = path11.join(dataDir, "timings", `${safeCid}.jsonl`);
  const byStep = /* @__PURE__ */ new Map();
  const sequentialTools = [];
  if (!fs10.existsSync(file)) return { byStep, sequentialTools };
  const lines = fs10.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean);
  for (const line of lines) {
    try {
      const rec = JSON.parse(line);
      if (typeof rec.stepIndex === "number" && rec.stepIndex >= 0) {
        byStep.set(rec.stepIndex, rec);
      } else if (rec.kind === "tool") {
        sequentialTools.push(rec);
      }
    } catch {
    }
  }
  return { byStep, sequentialTools };
}
function resolveTranscriptFile(conversationId, full = false) {
  const logsDir = path11.join(getBrainRoot(), conversationId, ".system_generated", "logs");
  const target = path11.join(logsDir, full ? "transcript_full.jsonl" : "transcript.jsonl");
  if (fs10.existsSync(target)) return target;
  return path11.join(logsDir, "transcript.jsonl");
}
function unquoteJsonStr(val) {
  if (typeof val !== "string") return "";
  let s = val.trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s);
      if (typeof parsed === "string") s = parsed;
    } catch {
    }
  }
  return s;
}
function summarizeToolCall(toolName, args) {
  const a = args || {};
  const base = (p) => {
    const s = unquoteJsonStr(p);
    return s ? path11.basename(s.replace(/\\/g, "/")) : "";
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
    return sum ? `${sum} \xB7 ${cmd}` : `Run command: ${cmd}`;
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
    return toolName === "update_focus" ? `Update focus: ${unquoteJsonStr(a.focus).slice(0, 50)}` : "Update step checklist";
  }
  return `Call ${toolName}`;
}
function classifyContextMessage(content) {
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
  if (content.includes("background task") || content.includes("subagent") || content.includes("A message arrives")) {
    return { label: "Background task / subagent message", category: "task_notify" };
  }
  return { label: "System context", category: "system" };
}
function formatArgsPreview(args) {
  if (!args || typeof args !== "object") return "{}";
  const compact = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string") {
      let clean = v;
      if (clean.startsWith('"') && clean.endsWith('"')) {
        try {
          clean = JSON.parse(clean);
        } catch {
        }
      }
      compact[k] = clean.length > 90 ? clean.slice(0, 89) + "\u2026" : clean;
    } else {
      const s = JSON.stringify(v);
      compact[k] = s && s.length > 90 ? s.slice(0, 89) + "\u2026" : v;
    }
  }
  const str = JSON.stringify(compact);
  return str.length > 220 ? str.slice(0, 219) + "\u2026" : str;
}
function detectSubagentConvId(toolName, output) {
  if (toolName !== "invoke_subagent" && toolName !== "send_message") return null;
  const brainRoot = getBrainRoot();
  const matches = output.match(UUID_RE) || [];
  for (const cand of matches) {
    if (fs10.existsSync(path11.join(brainRoot, cand))) {
      return cand;
    }
  }
  return null;
}
function extractNativeToolDurationMs(rawOut) {
  if (!rawOut) return null;
  const createdMatches = Array.from(rawOut.matchAll(/^Created At:\s*([^\r\n]+)$/gm));
  const completedMatches = Array.from(rawOut.matchAll(/^Completed At:\s*([^\r\n]+)$/gm));
  if (createdMatches.length === 0 || completedMatches.length === 0) return null;
  const startMs = Date.parse(createdMatches[0][1].trim());
  const endMs = Date.parse(completedMatches[completedMatches.length - 1][1].trim());
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return null;
  return Math.max(25, Math.min(3e5, endMs - startMs));
}
function parseTrajectoryFromFile(conversationId, transcriptPath, dataDir) {
  const bookmarks = listBookmarks(dataDir, conversationId);
  const emptyInit = {
    systemMessages: [],
    contextSummary: "",
    additionalMetadata: "",
    userSettingsNotices: [],
    distinctTools: [],
    firstModel: ""
  };
  if (!fs10.existsSync(transcriptPath)) {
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
      bookmarks
    };
  }
  const lines = fs10.readFileSync(transcriptPath, "utf8").split(/\r?\n/).filter(Boolean);
  const rawRows = [];
  for (const line of lines) {
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed === "object") rawRows.push(parsed);
    } catch {
    }
  }
  const rows = [];
  const stepPositions = /* @__PURE__ */ new Map();
  for (const row of rawRows) {
    if (typeof row.step_index === "number") {
      const existingPos = stepPositions.get(row.step_index);
      if (existingPos !== void 0) {
        rows[existingPos] = row;
        continue;
      }
      stepPositions.set(row.step_index, rows.length);
    }
    rows.push(row);
  }
  const { byStep } = loadHookTimings(dataDir, conversationId);
  let title = conversationId.slice(0, 8);
  let workspacePath;
  const initialContextSnapshot = {
    systemMessages: [],
    contextSummary: "",
    additionalMetadata: "",
    userSettingsNotices: [],
    distinctTools: [],
    firstModel: ""
  };
  const toolNameSet = /* @__PURE__ */ new Set();
  const turns = [];
  const swimlanes = [];
  let currentTurn = null;
  let pendingToolCalls = [];
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let modelCallCount = 0;
  let toolCallCount = 0;
  let timelineCursorMs = 0;
  let timelineMaxEndMs = 0;
  let prevRowMs = null;
  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx];
    const stepIndex = typeof row.step_index === "number" ? row.step_index : idx;
    const rowMs = row.created_at ? Date.parse(row.created_at) : NaN;
    if (prevRowMs !== null && Number.isFinite(rowMs) && rowMs >= prevRowMs) {
      const gapCap = row.type === "USER_INPUT" ? 800 : 400;
      timelineCursorMs += Math.min(gapCap, Math.max(40, rowMs - prevRowMs));
    } else if (idx > 0) {
      timelineCursorMs += row.type === "USER_INPUT" ? 600 : 200;
    }
    if (Number.isFinite(rowMs)) prevRowMs = rowMs;
    const nextRow = idx + 1 < rows.length ? rows[idx + 1] : void 0;
    const nextIsNewTurn = !nextRow || nextRow.type === "USER_INPUT";
    const nextRowMs = !nextIsNewTurn && nextRow?.created_at ? Date.parse(nextRow.created_at) : NaN;
    const fallbackDeltaMs = Number.isFinite(nextRowMs) && Number.isFinite(rowMs) && nextRowMs >= rowMs ? Math.min(45e3, Math.max(150, nextRowMs - rowMs)) : 650;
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
        totalDurationMs: 0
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
        timingSource: "log_delta"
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
        totalDurationMs: 0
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
      const preview = content.length > 420 ? content.slice(0, 419) + "\u2026" : content;
      const truncated = content.length > 420 || Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content");
      if (turns.length <= 1 && currentTurn.plannerSteps.length === 0) {
        initialContextSnapshot.systemMessages.push({
          stepIndex,
          label: cls.label,
          category: cls.category,
          preview,
          fullText: content,
          truncated: Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content")
        });
      }
      currentTurn.contexts.push({ stepIndex, preview, truncated });
      currentTurn.events.push({
        kind: "context",
        stepIndex,
        label: cls.label,
        category: cls.category,
        preview,
        truncated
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
      const timingSource = hookRec ? "hook_ms" : "log_delta";
      const inTok = Number(row.input_tokens || 0);
      const cacheTok = Number(row.cache_read_tokens || 0);
      const outTok = Number(row.output_tokens || 0);
      const promptTok = inTok + cacheTok;
      const hitRate = promptTok > 0 ? Math.round(cacheTok / promptTok * 1e3) / 10 : 0;
      const tokPerSec = durationMs >= 50 && outTok > 0 ? Math.round(outTok / (durationMs / 1e3) * 10) / 10 : null;
      totalInputTokens += inTok;
      totalCacheReadTokens += cacheTok;
      totalOutputTokens += outTok;
      currentTurn.totalTokens += inTok + cacheTok + outTok;
      currentTurn.totalDurationMs += durationMs;
      const plannerItem = {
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
        tools: []
      };
      currentTurn.plannerSteps.push(plannerItem);
      const hasCalls = Array.isArray(row.tool_calls) && row.tool_calls.length > 0;
      const phaseLabel = hasCalls ? plannerItem.content ? "Explain & call tools" : "Plan & call tools" : "Final reply";
      currentTurn.events.push({
        kind: "model",
        stepIndex,
        step: plannerItem,
        phaseLabel
      });
      pendingToolCalls = hasCalls ? row.tool_calls.map((tc) => {
        if (tc.name) toolNameSet.add(tc.name);
        return {
          name: tc.name || "tool",
          args: tc.args,
          planner: plannerItem
        };
      }) : [];
      const laneOffset = timelineCursorMs;
      const laneDur = Math.min(2e4, Math.max(150, durationMs));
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
        tokens: outTok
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
      const durationMs = hookRec ? hookRec.durationMs : nativeMs !== null ? nativeMs : fallbackDeltaMs;
      const timingSource = hookRec ? "hook_ms" : nativeMs !== null ? "native_ts" : "log_delta";
      const outPreview = rawOut.length > 360 ? rawOut.slice(0, 359) + "\u2026" : rawOut;
      const truncated = rawOut.length > 360 || Array.isArray(row.truncated_fields) && row.truncated_fields.includes("content");
      const toolItem = {
        stepIndex,
        toolName,
        friendlySummary,
        argsPreview: formatArgsPreview(matchedCall?.args),
        outputPreview: outPreview,
        status: row.status || "DONE",
        durationMs,
        timingSource,
        truncated,
        subagentConvId: detectSubagentConvId(toolName, rawOut)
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
            tools: [toolItem]
          });
        }
      }
      currentTurn.events.push({
        kind: "tool",
        stepIndex,
        tool: toolItem,
        friendlySummary
      });
      currentTurn.totalDurationMs += durationMs;
      const laneOffset = timelineCursorMs;
      const laneDur = Math.min(12e3, Math.max(120, durationMs));
      swimlanes.push({
        id: `t-${stepIndex}`,
        lane: "tool",
        stepIndex,
        turnIndex: currentTurn.turnIndex,
        label: toolName,
        status: row.status || "DONE",
        offsetMs: laneOffset,
        durationMs,
        timingSource
      });
      timelineCursorMs += laneDur;
      timelineMaxEndMs = Math.max(timelineMaxEndMs, laneOffset + laneDur);
    }
  }
  initialContextSnapshot.distinctTools = Array.from(toolNameSet);
  initialContextSnapshot.workspacePath = workspacePath;
  const totalPrompt = totalInputTokens + totalCacheReadTokens;
  const avgCacheHitRate = totalPrompt > 0 ? Math.round(totalCacheReadTokens / totalPrompt * 1e3) / 10 : 0;
  const activeDurationSum = turns.reduce((acc, t) => acc + t.totalDurationMs, 0);
  return {
    conversationId,
    title,
    workspacePath,
    totalDurationMs: activeDurationSum,
    timelineSpanMs: Math.max(1e3, timelineMaxEndMs),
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
    bookmarks
  };
}
function loadConversationTrajectory(conversationId, dataDir) {
  const tp = resolveTranscriptFile(conversationId, false);
  return parseTrajectoryFromFile(conversationId, tp, dataDir);
}
async function getFullStepPayload(conversationId, stepIndex) {
  const fullPath = resolveTranscriptFile(conversationId, true);
  if (!fs10.existsSync(fullPath)) {
    return { found: false, stepIndex };
  }
  const stream = fs10.createReadStream(fullPath, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let latestMatch;
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      if (!line.includes(`"step_index":${stepIndex}`) && !line.includes(`"step_index": ${stepIndex}`)) {
        continue;
      }
      try {
        const parsed = JSON.parse(line);
        if (parsed.step_index === stepIndex) {
          latestMatch = parsed;
        }
      } catch {
      }
    }
  } finally {
    rl.close();
    stream.destroy();
  }
  return latestMatch ? { found: true, stepIndex, row: latestMatch } : { found: false, stepIndex };
}
function getBookmarksFile(dataDir) {
  return path11.join(dataDir, "bookmarks.json");
}
function listBookmarks(dataDir, conversationId) {
  const raw = readJsonSafeSync(getBookmarksFile(dataDir), {});
  const items = Array.isArray(raw.items) ? raw.items : [];
  if (!conversationId) return items;
  return items.filter((b) => b.conversationId === conversationId);
}
function toggleBookmark(dataDir, input) {
  return withLockSync(dataDir, () => {
    const file = getBookmarksFile(dataDir);
    const raw = readJsonSafeSync(file, {});
    const items = Array.isArray(raw.items) ? raw.items : [];
    const existingIdx = items.findIndex(
      (b) => b.conversationId === input.conversationId && b.turnIndex === input.turnIndex
    );
    let action = "added";
    if (existingIdx !== -1) {
      items.splice(existingIdx, 1);
      action = "removed";
    } else {
      items.unshift({
        id: crypto4.randomBytes(4).toString("hex"),
        conversationId: input.conversationId,
        turnIndex: input.turnIndex,
        stepIndex: input.stepIndex,
        title: input.title || `Turn #${input.turnIndex}`,
        preview: input.preview.slice(0, 240),
        note: input.note,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      });
    }
    atomicWriteJsonSync(file, { items });
    return {
      action,
      items: items.filter((b) => b.conversationId === input.conversationId)
    };
  });
}

// src/server/mcp-server.ts
var APP_URI = "ui://memory-harness/app.html";
var APP_MIME = "text/html;profile=mcp-app";
var SERVER_NAME = "memory-harness";
var SERVER_VERSION = "0.4.0";
var SUPPORTED_PROTOCOLS = /* @__PURE__ */ new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);
var CORE_MODEL_TOOLS = [
  {
    name: "open_memory_harness",
    title: "Memory Harness",
    description: "Open or refresh the Memory Harness workbench (Aux Pane / Global) for live session-following trajectory inspection, Project <-> Global skill & native rule management, zero-pollution auto work logs, and persistent todos.",
    inputSchema: {
      type: "object",
      properties: {
        tab: {
          type: "string",
          enum: ["trace", "skills", "memory", "todos", "settings"]
        },
        conversationId: { type: "string" },
        workspacePath: { type: "string" }
      },
      additionalProperties: false
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Memory Harness" },
          { type: "global", title: "Memory Harness" }
        ]
      }
    }
  },
  {
    name: "memory",
    title: "5-Track Memory",
    description: "Query or update 5-track memory (user, memory, key, project, daily). Propose durable user/memory/key facts into the quarantine approval queue; review_status checks/completes periodic review.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "propose", "add", "archive", "review_status"]
        },
        target: {
          type: "string",
          enum: [
            "user",
            "memory",
            "key",
            "project",
            "daily",
            "user-archive",
            "memory-archive",
            "key-archive",
            "todo-project",
            "todo-work",
            "todo-life",
            "todo-daily"
          ]
        },
        content: { type: "string" },
        summary: { type: "string" },
        branches: { type: "array", items: { type: "string" } },
        filter: { type: "string" },
        branch: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        date: { type: "string" },
        limit: { type: "integer" },
        entryId: { type: "string" },
        reason: { type: "string" },
        subAction: { type: "string", enum: ["check", "complete"] },
        forceDirect: { type: "boolean" },
        workspacePath: { type: "string" },
        conversationId: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "skill_manage",
    title: "Project & Global Skills",
    description: "List, read, propose new (quarantine), patch (requires prior read), or toggle project (.agents/skills) and global (~/.gemini/config/skills) skills.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "read", "create", "patch", "toggle"]
        },
        name: { type: "string" },
        targetScope: { type: "string", enum: ["project", "global"] },
        content: { type: "string" },
        reason: { type: "string" },
        enabled: { type: "boolean" },
        workspacePath: { type: "string" },
        conversationId: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    }
  },
  {
    name: "dtodo",
    title: "4-Track Todo",
    description: "Manage 4-track persistent cross-session todos (project, work, life, daily). Default list returns at most 8 prioritized active/due items; use all=true for full view.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "add", "done", "update", "remove"]
        },
        target: { type: "string", enum: ["project", "work", "life", "daily"] },
        id: { type: "string" },
        text: { type: "string" },
        quadrant: { type: "string", enum: ["q1", "q2", "q3", "q4"] },
        due: { type: "string" },
        cat: { type: "string" },
        status: { type: "string", enum: ["pending", "doing", "done", "blocked", "cancelled"] },
        all: { type: "boolean" },
        workspacePath: { type: "string" }
      },
      required: ["action"],
      additionalProperties: false
    }
  }
];
var APP_ONLY_NAMES = [
  "app_poll_state",
  "app_bootstrap",
  "app_get_trajectory",
  "app_get_step_full",
  "app_bookmark",
  "app_translate_text",
  "app_memory_action",
  "app_rules_action",
  "app_skill_action",
  "app_todo_action",
  "app_system_action"
];
var APP_ONLY_TOOLS = APP_ONLY_NAMES.map((name) => ({
  name,
  title: name,
  description: `App-only UI handler: ${name}`,
  inputSchema: { type: "object", additionalProperties: true },
  _meta: { ui: { visibility: ["app"] } }
}));
var MemoryHarnessServer = class {
  dataDir;
  appHtmlPath;
  workspaceRoots = [];
  useContentLength = false;
  constructor(dataDir, appHtmlPath) {
    this.dataDir = dataDir;
    if (appHtmlPath) {
      this.appHtmlPath = appHtmlPath;
    } else {
      const here = path12.dirname(fileURLToPath(import.meta.url));
      const sameDir = path12.join(here, "app.html");
      const distDir = path12.resolve(here, "..", "..", "dist", "app.html");
      this.appHtmlPath = fs11.existsSync(sameDir) ? sameDir : distDir;
    }
  }
  setWorkspaceRoots(roots) {
    this.workspaceRoots = roots.filter(Boolean);
  }
  resolveActiveWorkspace(explicitWs) {
    if (explicitWs && explicitWs.trim()) return explicitWs.trim();
    const active = readJsonSafeSync(
      path12.join(this.dataDir, "active_session.json"),
      null
    );
    if (active?.workspacePath?.trim()) return active.workspacePath.trim();
    if (this.workspaceRoots.length > 0) return this.workspaceRoots[0];
    const projects = listRegisteredProjects(this.dataDir);
    return projects[0]?.path || null;
  }
  resolveProject(projectId, explicitWs) {
    if (projectId && projectId.trim()) {
      const found = getProjectMetaById(projectId.trim(), this.dataDir);
      if (found) return found;
    }
    const ws = this.resolveActiveWorkspace(explicitWs);
    return ws ? resolveProjectIdentity(ws, this.dataDir) : null;
  }
  statStamp(p) {
    try {
      if (!p || !fs11.existsSync(p)) return "0";
      const st = fs11.statSync(p);
      return `${st.size}:${Math.trunc(st.mtimeMs)}`;
    } catch {
      return "0";
    }
  }
  computeStateDigest(convId, projectMeta, isRunning) {
    const brainTp = convId ? path12.join(getBrainRoot(), convId, ".system_generated", "logs", "transcript.jsonl") : "";
    const projDir = projectMeta ? getProjectMemoryDir(projectMeta, this.dataDir) : "";
    const ws = projectMeta?.path || "";
    const geminiConfig = getGeminiConfigDir();
    const parts = [
      convId || "-",
      projectMeta?.id || "-",
      isRunning ? "1" : "0",
      this.statStamp(brainTp),
      this.statStamp(path12.join(this.dataDir, "suggestions.json")),
      this.statStamp(path12.join(this.dataDir, "state_meta.json")),
      this.statStamp(path12.join(this.dataDir, "settings.json")),
      this.statStamp(path12.join(this.dataDir, "pending-skills")),
      projDir ? this.statStamp(path12.join(projDir, "KEY.md")) : "0",
      projDir ? this.statStamp(path12.join(projDir, "PROJECT_LOG.md")) : "0",
      projDir ? this.statStamp(path12.join(projDir, "TODOS.md")) : "0",
      ws ? this.statStamp(path12.join(ws, ".agents", "skills")) : "0",
      ws ? this.statStamp(path12.join(ws, ".agents", "rules")) : "0",
      this.statStamp(path12.join(geminiConfig, "skills")),
      this.statStamp(path12.join(geminiConfig, "rules"))
    ];
    return parts.join("|");
  }
  captureHostHint(args, meta) {
    const metaConv = typeof meta?.conversationId === "string" && meta.conversationId || typeof meta?.["com.google.antigravity/conversationId"] === "string" && String(meta["com.google.antigravity/conversationId"]) || "";
    const candidateConv = (typeof args.conversationId === "string" ? args.conversationId.trim() : "") || metaConv.trim();
    const candidateWs = (typeof args.workspacePath === "string" ? args.workspacePath.trim() : "") || (typeof meta?.workspacePath === "string" ? meta.workspacePath.trim() : "");
    if (!candidateConv && !candidateWs) return;
    if (candidateConv) {
      const tp = path12.join(getBrainRoot(), candidateConv, ".system_generated", "logs", "transcript.jsonl");
      if (fs11.existsSync(tp) && !isTopLevelTranscript(tp).topLevel) {
        return;
      }
    }
    const activeFile = path12.join(this.dataDir, "active_session.json");
    const prev = readJsonSafeSync(activeFile, null);
    const resolvedWs = candidateWs || (candidateConv ? resolveWorkspaceForConversation(candidateConv, this.dataDir) || "" : "") || prev?.workspacePath || "";
    const proj = resolvedWs ? resolveProjectIdentity(resolvedWs, this.dataDir) : null;
    atomicWriteJsonSync(activeFile, {
      conversationId: candidateConv || prev?.conversationId || "",
      workspacePath: proj?.path || resolvedWs,
      projectId: proj?.id || prev?.projectId || "",
      projectName: proj?.name || (resolvedWs ? path12.basename(resolvedWs) : prev?.projectName || ""),
      title: candidateConv === prev?.conversationId ? prev?.title : void 0,
      isRunning: prev?.isRunning ?? false,
      lsAddress: prev?.lsAddress,
      csrfToken: prev?.csrfToken,
      updatedAt: Date.now()
    });
  }
  async resolveSessionAndProject(args) {
    const followActive = args.followActive !== false;
    const reqConvId = typeof args.conversationId === "string" && args.conversationId.trim() ? args.conversationId.trim() : void 0;
    const reqProjectId = typeof args.projectId === "string" && args.projectId.trim() ? args.projectId.trim() : void 0;
    const reqWs = typeof args.workspacePath === "string" && args.workspacePath.trim() ? args.workspacePath.trim() : void 0;
    const enableWatcher = Boolean(args._enableWatcher);
    if (enableWatcher) {
      await primeWindowTitleOnce(220);
    }
    const resolvedCur = await resolveFocusedConversation(this.dataDir, {
      pinnedConvId: reqConvId || null,
      followActive: reqConvId ? false : followActive,
      preferredWorkspacePath: reqWs || this.resolveActiveWorkspace(),
      enableWindowWatcher: enableWatcher
    });
    let activeProject = null;
    let activeWs = null;
    if (reqProjectId && (!followActive || reqConvId)) {
      activeProject = getProjectMetaById(reqProjectId, this.dataDir);
      activeWs = activeProject?.path || null;
    }
    if (!activeProject) {
      const convWs = resolvedCur.workspacePath || (resolvedCur.activeConvId ? resolveWorkspaceForConversation(resolvedCur.activeConvId, this.dataDir) : null) || reqWs || this.resolveActiveWorkspace();
      if (convWs) {
        activeProject = resolveProjectIdentity(convWs, this.dataDir);
        activeWs = activeProject?.path || canonicalizePath(convWs);
      }
    }
    return { resolvedCur, activeProject, activeWs };
  }
  readAgentsRulesText() {
    const here = path12.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path12.resolve(here, "../rules/AGENTS.md"),
      path12.resolve(here, "../../rules/AGENTS.md"),
      path12.join(getHomeDir(), ".gemini", "config", "plugins", "memory-harness", "rules", "AGENTS.md"),
      path12.join(getHomeDir(), ".gemini", "config", "plugins", "agy-memory-harness", "rules", "AGENTS.md")
    ];
    for (const cand of candidates) {
      try {
        if (fs11.existsSync(cand)) return fs11.readFileSync(cand, "utf8");
      } catch {
      }
    }
    return "";
  }
  async buildBootstrapPayload(args) {
    const settings = loadSettings(this.dataDir);
    const { resolvedCur, activeProject, activeWs } = await this.resolveSessionAndProject({
      ...args,
      _enableWatcher: args._enableWatcher !== false
    });
    const currentBranch = activeWs ? detectGitBranch(activeWs) : null;
    const gitBranches = activeWs ? listGitBranches(activeWs) : [];
    const projects = listRegisteredProjects(this.dataDir);
    const activeConvId = resolvedCur.activeConvId;
    const currentSessionConvId = resolvedCur.currentSessionConvId;
    const trajectory = activeConvId ? loadConversationTrajectory(activeConvId, this.dataDir) : null;
    const userRead = readTrackEntries("user", this.dataDir);
    const memRead = readTrackEntries("memory", this.dataDir);
    const userArchive = readTrackEntries("user-archive", this.dataDir).entries;
    const memoryArchive = readTrackEntries("memory-archive", this.dataDir).entries;
    const dailyDates = listDailyLogDates(this.dataDir);
    const selectedDailyDate = typeof args.dailyDate === "string" && args.dailyDate.trim() ? args.dailyDate.trim() : dailyDates[0] || todayDateStr();
    const dailyRead = readTrackEntries("daily", this.dataDir, { date: selectedDailyDate });
    const keyRead = activeProject ? readTrackEntries("key", this.dataDir, { projectMeta: activeProject }) : { filePath: "", entries: [], raw: "" };
    const keyArchive = activeProject ? readTrackEntries("key-archive", this.dataDir, { projectMeta: activeProject }).entries : [];
    const projectLogRead = activeProject ? readTrackEntries("project", this.dataDir, { projectMeta: activeProject }) : { filePath: "", entries: [], raw: "" };
    const suggestions = listSuggestions(this.dataDir);
    const skills = listAllSkills(this.dataDir, activeWs);
    const nativeRules = inspectNativeRules(activeWs);
    const todos = listAllTodosForUI(this.dataDir, {
      workspacePath: activeWs,
      projectMeta: activeProject
    });
    const gitSyncStatus = getGitSyncStatus(activeProject, this.dataDir);
    const stateDigest = this.computeStateDigest(activeConvId, activeProject, resolvedCur.isRunning);
    return {
      version: SERVER_VERSION,
      dataDir: this.dataDir,
      settings,
      projects,
      activeProject,
      activeWorkspacePath: activeWs,
      currentBranch,
      gitBranches,
      activeConvId,
      currentSessionConvId,
      currentSessionTitle: resolvedCur.activeConvTitle || trajectory?.title || activeConvId.slice(0, 8),
      currentSessionRunning: resolvedCur.isRunning,
      matchSource: resolvedCur.matchSource,
      focusedWindowTitle: resolvedCur.focusedWindowTitle || "",
      recentSessions: resolvedCur.recentSessions,
      stateDigest,
      trajectory,
      nativeRules,
      memories: {
        user: userRead.entries,
        memory: memRead.entries,
        key: keyRead.entries,
        project: [...projectLogRead.entries].reverse().slice(0, 500),
        daily: [...dailyRead.entries].reverse(),
        dailyDates,
        selectedDailyDate,
        userArchive,
        memoryArchive,
        keyArchive,
        rawFiles: {
          project: projectLogRead.raw,
          key: keyRead.raw,
          daily: dailyRead.raw,
          memory: memRead.raw,
          user: userRead.raw,
          agentsRules: this.readAgentsRulesText()
        },
        projectMemoryDir: activeProject ? getProjectMemoryDir(activeProject, this.dataDir) : "",
        globalDir: path12.join(this.dataDir, "global")
      },
      suggestions,
      skills,
      todos,
      gitSyncStatus
    };
  }
  getToolsList() {
    return [...CORE_MODEL_TOOLS, ...APP_ONLY_TOOLS];
  }
  handleToolCall(name, args, meta) {
    return this._handleToolCallInternal(name, args, meta);
  }
  async _handleToolCallInternal(name, args, meta) {
    try {
      if (!name.startsWith("app_")) {
        this.captureHostHint(args, meta);
      }
      if (name === "open_memory_harness") {
        const payload = await this.buildBootstrapPayload({
          ...args,
          followActive: !args.conversationId,
          _enableWatcher: true
        });
        const sugCount = Array.isArray(payload.suggestions) ? payload.suggestions.length : 0;
        const projName = payload.activeProject?.name || "Global";
        return {
          content: [
            {
              type: "text",
              text: `Memory Harness workbench ready (Project: ${projName}, Pending suggestions: ${sugCount}, Branch: ${payload.currentBranch || "none"}).`
            }
          ],
          structuredContent: {
            initialTab: typeof args.tab === "string" ? args.tab : void 0,
            activeProjectId: payload.activeProject?.id || void 0,
            activeConvId: payload.activeConvId || void 0
          },
          isError: false
        };
      }
      if (name === "memory") {
        return this.execMemoryTool(args);
      }
      if (name === "skill_manage") {
        return this.execSkillTool(args);
      }
      if (name === "dtodo") {
        return this.execTodoTool(args);
      }
      if (name === "app_poll_state") {
        const { resolvedCur, activeProject, activeWs } = await this.resolveSessionAndProject({
          ...args,
          _enableWatcher: true
        });
        const stateDigest = this.computeStateDigest(
          resolvedCur.activeConvId,
          activeProject,
          resolvedCur.isRunning
        );
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            activeConvId: resolvedCur.activeConvId,
            activeConvTitle: resolvedCur.activeConvTitle,
            currentSessionConvId: resolvedCur.currentSessionConvId,
            isRunning: resolvedCur.isRunning,
            matchSource: resolvedCur.matchSource,
            activeProjectId: activeProject?.id || "",
            activeProjectName: activeProject?.name || "",
            activeWorkspacePath: activeWs || "",
            stateDigest
          },
          isError: false
        };
      }
      if (name === "app_bootstrap") {
        const payload = await this.buildBootstrapPayload({
          ...args,
          _enableWatcher: args._enableWatcher !== false
        });
        return { content: [{ type: "text", text: "ok" }], structuredContent: payload, isError: false };
      }
      if (name === "app_get_trajectory") {
        const { resolvedCur, activeProject, activeWs } = await this.resolveSessionAndProject({
          ...args,
          _enableWatcher: true
        });
        const targetId = resolvedCur.activeConvId;
        const trajectory = targetId ? loadConversationTrajectory(targetId, this.dataDir) : null;
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: {
            activeConvId: targetId,
            currentSessionConvId: resolvedCur.currentSessionConvId,
            currentSessionTitle: resolvedCur.activeConvTitle,
            currentSessionRunning: resolvedCur.isRunning,
            trajectory,
            activeProject,
            nativeRules: inspectNativeRules(activeWs)
          },
          isError: false
        };
      }
      if (name === "app_translate_text") {
        const text = typeof args.text === "string" ? args.text : "";
        const targetLang = args.targetLang === "en" ? "en" : "zh-CN";
        const res = await translateText(text, this.dataDir, { targetLang });
        return {
          content: [{ type: "text", text: res.ok ? res.translated : res.error || "Translation failed" }],
          structuredContent: res,
          isError: !res.ok
        };
      }
      if (name === "app_get_step_full") {
        const cid = typeof args.conversationId === "string" ? args.conversationId.trim() : "";
        const stepIndex = Number(args.stepIndex);
        if (!cid || !Number.isInteger(stepIndex)) {
          return { content: [{ type: "text", text: "Invalid conversationId or stepIndex" }], isError: true };
        }
        const full = await getFullStepPayload(cid, stepIndex);
        return {
          content: [{ type: "text", text: "ok" }],
          structuredContent: full,
          isError: false
        };
      }
      if (name === "app_bookmark") {
        const action = String(args.action || "toggle");
        const cid = String(args.conversationId || "");
        const turnIndex = Number(args.turnIndex || 1);
        const stepIndex = Number(args.stepIndex || 0);
        if (action === "to_memory") {
          const proj = this.resolveProject(
            typeof args.projectId === "string" ? args.projectId : void 0,
            void 0
          );
          const target = String(args.target || "key") || "key";
          const res2 = proposeSuggestion(this.dataDir, {
            kind: "memory",
            target,
            content: String(args.preview || args.title || ""),
            summary: typeof args.title === "string" ? args.title : void 0,
            workspacePath: proj?.path || null,
            reason: `Promoted from conversation ${cid.slice(0, 8)} Turn #${turnIndex}`
          });
          return {
            content: [{ type: "text", text: "Proposed bookmark to memory queue" }],
            structuredContent: { suggestion: res2.item, suggestions: listSuggestions(this.dataDir) },
            isError: false
          };
        }
        const res = toggleBookmark(this.dataDir, {
          conversationId: cid,
          turnIndex,
          stepIndex,
          title: String(args.title || `Turn #${turnIndex}`),
          preview: String(args.preview || "")
        });
        return {
          content: [{ type: "text", text: res.action }],
          structuredContent: res,
          isError: false
        };
      }
      if (name === "app_memory_action") {
        return this.execAppMemoryAction(args);
      }
      if (name === "app_rules_action") {
        return this.execAppRulesAction(args);
      }
      if (name === "app_skill_action") {
        return this.execAppSkillAction(args);
      }
      if (name === "app_todo_action") {
        return this.execAppTodoAction(args);
      }
      if (name === "app_system_action") {
        return this.execAppSystemAction(args);
      }
      return { content: [{ type: "text", text: `Unknown tool: ${name}` }], isError: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: msg }], isError: true };
    }
  }
  execMemoryTool(args) {
    const action = String(args.action || "");
    const target = String(args.target || "project");
    const ws = this.resolveActiveWorkspace(
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    const settings = loadSettings(this.dataDir);
    const convId = typeof args.conversationId === "string" ? args.conversationId : "";
    if (action === "review_status") {
      const sub = String(args.subAction || "check");
      const session = convId ? loadSessionState(this.dataDir, convId) : null;
      if (sub === "complete" && session) {
        session.turnsSinceReview = 0;
        session.updatedAt = Date.now();
        saveSessionState(this.dataDir, session);
        return {
          content: [{ type: "text", text: JSON.stringify({ due: false, turnsSinceReview: 0 }) }]
        };
      }
      const turns = session?.turnsSinceReview ?? 0;
      const due = settings.reviewEnabled && turns >= settings.reviewInterval;
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify({
              due,
              turnsSinceReview: turns,
              reviewInterval: settings.reviewInterval
            })
          }
        ]
      };
    }
    if (action === "list") {
      if (target !== "user" && target !== "memory" && target !== "key" && target !== "project" && target !== "daily" && target !== "user-archive" && target !== "memory-archive" && target !== "key-archive") {
        return { content: [{ type: "text", text: `Unsupported list target: ${target}` }], isError: true };
      }
      const items = queryMemoryEntries(target, this.dataDir, {
        workspacePath: ws,
        filter: typeof args.filter === "string" ? args.filter : void 0,
        branch: typeof args.branch === "string" ? args.branch : void 0,
        since: typeof args.since === "string" ? args.since : void 0,
        until: typeof args.until === "string" ? args.until : void 0,
        date: typeof args.date === "string" ? args.date : void 0,
        limit: typeof args.limit === "number" ? args.limit : 25
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                target,
                count: items.length,
                entries: items.map((e) => ({
                  id: e.id,
                  date: e.date,
                  branches: e.branches,
                  summary: e.summary,
                  body: e.body
                }))
              },
              null,
              2
            )
          }
        ]
      };
    }
    if (action === "propose" || action === "add" && !settings.directWriteMemory && !args.forceDirect && (target === "user" || target === "memory" || target === "key")) {
      const content = typeof args.content === "string" ? args.content : "";
      const validTargets = /* @__PURE__ */ new Set([
        "user",
        "memory",
        "key",
        "todo-project",
        "todo-work",
        "todo-life",
        "todo-daily"
      ]);
      const sugTarget = validTargets.has(target) ? target : "key";
      const isTodo = sugTarget.startsWith("todo-");
      const res = proposeSuggestion(this.dataDir, {
        kind: isTodo ? "todo" : "memory",
        target: sugTarget,
        content,
        summary: typeof args.summary === "string" ? args.summary : void 0,
        branches: Array.isArray(args.branches) ? args.branches : null,
        workspacePath: ws,
        reason: typeof args.reason === "string" ? args.reason : void 0
      });
      return {
        content: [
          {
            type: "text",
            text: `Queued ${sugTarget} suggestion (${res.item.id}, count=${res.item.count}). User can approve it in Memory Harness.`
          }
        ]
      };
    }
    if (action === "add") {
      if (target !== "user" && target !== "memory" && target !== "key" && target !== "project" && target !== "daily") {
        return { content: [{ type: "text", text: `Invalid add target: ${target}` }], isError: true };
      }
      const res = addTrackEntry(target, this.dataDir, {
        content: String(args.content || ""),
        summary: typeof args.summary === "string" ? args.summary : void 0,
        branches: Array.isArray(args.branches) ? args.branches : null,
        workspacePath: ws,
        date: typeof args.date === "string" ? args.date : void 0
      });
      return {
        content: [
          {
            type: "text",
            text: res.deduplicated ? `Similar entry already exists in ${target} (${res.entry.id}).` : `Added entry ${res.entry.id} to ${target}.`
          }
        ]
      };
    }
    if (action === "archive") {
      const entryId = String(args.entryId || "").trim();
      if (!entryId) return { content: [{ type: "text", text: "entryId required" }], isError: true };
      if (target !== "user" && target !== "memory" && target !== "key") {
        return { content: [{ type: "text", text: "archive supports user, memory, key" }], isError: true };
      }
      const res = moveEntryBetweenTrackAndArchive(target, this.dataDir, entryId, {
        workspacePath: ws
      });
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    return { content: [{ type: "text", text: `Unsupported memory action: ${action}` }], isError: true };
  }
  execSkillTool(args) {
    const action = String(args.action || "list");
    const ws = this.resolveActiveWorkspace(
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    const convId = typeof args.conversationId === "string" ? args.conversationId : "";
    if (action === "list") {
      const all = listAllSkills(this.dataDir, ws);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                count: all.length,
                skills: all.map((s) => ({
                  name: s.name,
                  scope: s.scope,
                  enabled: s.enabled,
                  description: s.description
                }))
              },
              null,
              2
            )
          }
        ]
      };
    }
    const name = String(args.name || "").trim();
    if (!name || !isValidSkillName(name)) {
      return { content: [{ type: "text", text: `Valid kebab-case skill name required` }], isError: true };
    }
    if (action === "read") {
      const all = listAllSkills(this.dataDir, ws);
      const match = all.find((s) => s.name === name);
      if (!match) return { content: [{ type: "text", text: `Skill '${name}' not found` }], isError: true };
      const text = readSkillTextFile(match.dirPath, "SKILL.md");
      if (convId) {
        const sess = loadSessionState(this.dataDir, convId);
        if (sess && !sess.readSkills.includes(name)) {
          sess.readSkills.push(name);
          saveSessionState(this.dataDir, sess);
        }
      }
      return { content: [{ type: "text", text }] };
    }
    if (action === "create") {
      const res = createPendingSkill(this.dataDir, {
        name,
        content: String(args.content || ""),
        targetScope: args.targetScope === "global" ? "global" : "project",
        workspacePath: ws,
        reason: typeof args.reason === "string" ? args.reason : void 0
      });
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    if (action === "patch") {
      if (convId) {
        const sess = loadSessionState(this.dataDir, convId);
        if (sess && !sess.readSkills.includes(name)) {
          return {
            content: [
              {
                type: "text",
                text: `Read-before-write guard: call skill_manage(action="read", name="${name}") before patching.`
              }
            ],
            isError: true
          };
        }
      }
      const all = listAllSkills(this.dataDir, ws);
      const match = all.find(
        (s) => s.name === name && (s.scope === "project" || s.scope === "global" || s.scope === "pending")
      );
      if (!match) {
        return { content: [{ type: "text", text: `Editable skill '${name}' not found` }], isError: true };
      }
      writeSkillTextFile(match.dirPath, "SKILL.md", String(args.content || ""));
      return { content: [{ type: "text", text: `Patched ${match.scope} skill '${name}'.` }] };
    }
    if (action === "toggle") {
      const scope = args.targetScope === "global" ? "global" : "project";
      const res = toggleSkillEnabled(
        this.dataDir,
        name,
        scope,
        args.enabled !== false,
        ws
      );
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    return { content: [{ type: "text", text: `Unknown skill action: ${action}` }], isError: true };
  }
  execTodoTool(args) {
    const action = String(args.action || "list");
    const ws = this.resolveActiveWorkspace(
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    if (action === "list") {
      const items = listSmartTodos(this.dataDir, {
        workspacePath: ws,
        all: Boolean(args.all),
        track: typeof args.target === "string" ? args.target : void 0,
        status: typeof args.status === "string" ? args.status : void 0,
        quadrant: typeof args.quadrant === "string" ? args.quadrant : void 0
      });
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                count: items.length,
                items: items.map((i) => ({
                  id: i.id,
                  track: i.track,
                  status: i.status,
                  quadrant: i.quadrant,
                  due: i.due,
                  cat: i.cat,
                  text: i.text
                }))
              },
              null,
              2
            )
          }
        ]
      };
    }
    if (action === "add") {
      const track = typeof args.target === "string" ? args.target : ws ? "project" : "work";
      const item = addTodoItem(track, this.dataDir, {
        text: String(args.text || ""),
        quadrant: typeof args.quadrant === "string" ? args.quadrant : null,
        due: typeof args.due === "string" ? args.due : null,
        cat: typeof args.cat === "string" ? args.cat : null,
        workspacePath: ws
      });
      return { content: [{ type: "text", text: `Added todo [${item.id}] to ${item.track}.` }] };
    }
    const id = String(args.id || "").trim();
    if (!id) return { content: [{ type: "text", text: "Todo id required" }], isError: true };
    if (action === "done") {
      const res = updateTodoById(this.dataDir, id, { status: "done" }, { workspacePath: ws });
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    if (action === "update") {
      const res = updateTodoById(
        this.dataDir,
        id,
        {
          status: typeof args.status === "string" ? args.status : void 0,
          text: typeof args.text === "string" ? args.text : void 0,
          quadrant: typeof args.quadrant === "string" ? args.quadrant : void 0,
          due: typeof args.due === "string" ? args.due : void 0,
          cat: typeof args.cat === "string" ? args.cat : void 0
        },
        { workspacePath: ws }
      );
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    if (action === "remove") {
      const res = removeTodoById(this.dataDir, id, { workspacePath: ws });
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    return { content: [{ type: "text", text: `Unsupported dtodo action: ${action}` }], isError: true };
  }
  async execAppMemoryAction(args) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : void 0,
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : void 0;
    const bootstrapArgs = {
      projectId: proj?.id,
      conversationId: convIdArg,
      followActive: args.followActive
    };
    if (action === "approve") {
      const id = String(args.id || "");
      const item = consumeSuggestion(this.dataDir, id);
      if (!item) return { content: [{ type: "text", text: "Suggestion not found" }], isError: true };
      const target = typeof args.target === "string" ? args.target : item.target;
      const content = typeof args.content === "string" && args.content.trim() ? args.content : item.content;
      const summary = typeof args.summary === "string" ? args.summary : item.summary;
      const branches = Array.isArray(args.branches) ? args.branches : item.branches;
      if (target.startsWith("todo-")) {
        const todoTrack = target.replace("todo-", "");
        addTodoItem(todoTrack, this.dataDir, {
          text: content,
          quadrant: args.quadrant ?? item.quadrant ?? null,
          due: args.due ?? item.due ?? null,
          cat: item.cat ?? null,
          workspacePath: item.workspacePath || ws
        });
      } else if (args.exportAsNativeRule === "project" || args.exportAsNativeRule === "global") {
        const ruleScope = args.exportAsNativeRule;
        const ruleName = summary || `sug-${item.id}`;
        const saved = saveNativeRule({
          scope: ruleScope,
          fileName: ruleName,
          content: `# ${summary || item.id}

${content}`,
          workspacePath: item.workspacePath || ws
        });
        if (!saved.ok) {
          return { content: [{ type: "text", text: saved.message }], isError: true };
        }
      } else {
        addTrackEntry(target, this.dataDir, {
          content,
          summary,
          branches,
          workspacePath: target === "key" ? item.workspacePath || ws : null,
          projectMeta: target === "key" ? item.workspacePath ? void 0 : proj : null
        });
      }
      return {
        content: [{ type: "text", text: "Approved" }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs)
      };
    }
    if (action === "archive_sug") {
      const item = consumeSuggestion(this.dataDir, String(args.id || ""));
      if (!item) return { content: [{ type: "text", text: "Suggestion not found" }], isError: true };
      if (item.target.startsWith("todo-")) {
        addTodoItem("todo-archive", this.dataDir, {
          text: item.content,
          quadrant: item.quadrant,
          due: item.due,
          cat: item.cat,
          originalTrack: item.target.replace("todo-", "")
        });
      } else {
        const archiveMap = {
          user: "user-archive",
          memory: "memory-archive",
          key: "key-archive"
        };
        const archTrack = archiveMap[item.target] || "memory-archive";
        addTrackEntry(archTrack, this.dataDir, {
          content: item.content,
          summary: item.summary,
          branches: item.branches,
          workspacePath: item.workspacePath || ws,
          projectMeta: proj,
          skipDedup: true
        });
      }
      return {
        content: [{ type: "text", text: "Archived" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
      };
    }
    if (action === "reject") {
      rejectSuggestion(this.dataDir, String(args.id || ""));
      return {
        content: [{ type: "text", text: "Rejected" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
      };
    }
    if (action === "batch_approve" || action === "batch_reject") {
      const ids = Array.isArray(args.ids) ? args.ids : [];
      for (const id of ids) {
        if (action === "batch_reject") {
          rejectSuggestion(this.dataDir, id);
        } else {
          await this.execAppMemoryAction({ action: "approve", id, projectId: proj?.id, conversationId: convIdArg });
        }
      }
      return {
        content: [{ type: "text", text: "Batch processed" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
      };
    }
    if (action === "add_entry") {
      const track = String(args.track || "key");
      addTrackEntry(track, this.dataDir, {
        content: String(args.content || ""),
        summary: typeof args.summary === "string" ? args.summary : void 0,
        branches: Array.isArray(args.branches) ? args.branches : null,
        workspacePath: ws,
        projectMeta: proj,
        skipDedup: Boolean(args.skipDedup)
      });
      return {
        content: [{ type: "text", text: "Added" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
      };
    }
    if (action === "update_entry") {
      const track = String(args.track || "key");
      const res = updateTrackEntry(track, this.dataDir, String(args.entryId || ""), {
        content: typeof args.content === "string" ? args.content : void 0,
        summary: args.summary !== void 0 ? args.summary : void 0,
        branches: args.branches !== void 0 ? args.branches : void 0,
        workspacePath: ws,
        projectMeta: proj,
        date: typeof args.date === "string" ? args.date : void 0
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok
      };
    }
    if (action === "delete_entry") {
      const track = String(args.track || "key");
      const res = removeTrackEntry(track, this.dataDir, String(args.entryId || ""), {
        workspacePath: ws,
        projectMeta: proj,
        date: typeof args.date === "string" ? args.date : void 0
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok
      };
    }
    if (action === "move_archive") {
      const track = String(args.track || "memory");
      const res = moveEntryBetweenTrackAndArchive(track, this.dataDir, String(args.entryId || ""), {
        workspacePath: ws,
        projectMeta: proj
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok
      };
    }
    if (action === "promote_demote") {
      const fromTrack = args.fromTrack === "memory" ? "memory" : "key";
      const res = promoteOrDemoteMemoryEntry(this.dataDir, {
        fromTrack,
        entryId: String(args.entryId || ""),
        workspacePath: ws,
        projectMeta: proj,
        copyOnly: Boolean(args.copyOnly)
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok
      };
    }
    if (action === "promote_log_to_key") {
      if (!proj) {
        return { content: [{ type: "text", text: "Bind an active project workspace first." }], isError: true };
      }
      const addRes = addTrackEntry("key", this.dataDir, {
        content: String(args.content || ""),
        summary: typeof args.summary === "string" ? args.summary : void 0,
        branches: Array.isArray(args.branches) ? args.branches : null,
        projectMeta: proj
      });
      return {
        content: [
          {
            type: "text",
            text: addRes.deduplicated ? `KEY.md already contains a very similar entry (${addRes.entry.id})` : `Distilled log entry into KEY.md (${addRes.entry.id})`
          }
        ],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj.id, conversationId: convIdArg })
      };
    }
    if (action === "switch_storage" && proj) {
      const mode = args.storageMode === "workspace" ? "workspace" : "central";
      const res = switchProjectStorageMode(proj.id, mode, this.dataDir);
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj.id, conversationId: convIdArg }),
        isError: !res.ok
      };
    }
    if (action === "git_sync" && proj) {
      const res = syncProjectMemoryWithGit(proj, this.dataDir, {
        push: Boolean(args.push),
        remoteUrl: typeof args.remoteUrl === "string" ? args.remoteUrl : void 0
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: {
          syncResult: res,
          ...await this.buildBootstrapPayload({ projectId: proj.id, conversationId: convIdArg })
        },
        isError: !res.ok
      };
    }
    return { content: [{ type: "text", text: `Unknown app_memory_action: ${action}` }], isError: true };
  }
  async execAppRulesAction(args) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : void 0,
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : void 0;
    const bootstrapArgs = {
      projectId: proj?.id,
      conversationId: convIdArg,
      followActive: args.followActive
    };
    if (action === "save_rule") {
      const res = saveNativeRule({
        scope: args.scope === "global" ? "global" : "project",
        fileName: typeof args.fileName === "string" ? args.fileName : void 0,
        targetPath: typeof args.targetPath === "string" ? args.targetPath : void 0,
        content: String(args.content || ""),
        workspacePath: ws
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : void 0,
        isError: !res.ok
      };
    }
    if (action === "delete_rule") {
      const res = deleteNativeRule({
        scope: args.scope === "global" ? "global" : "project",
        filePath: String(args.filePath || ""),
        workspacePath: ws
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : void 0,
        isError: !res.ok
      };
    }
    if (action === "migrate_rule") {
      const fromScope = args.fromScope === "global" ? "global" : "project";
      const toScope = fromScope === "project" ? "global" : "project";
      const res = migrateNativeRuleScope({
        filePath: String(args.filePath || ""),
        fromScope,
        toScope,
        workspacePath: ws,
        move: Boolean(args.move)
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : void 0,
        isError: !res.ok
      };
    }
    if (action === "export_memory_to_rule") {
      const track = args.track === "memory" || args.track === "user" ? args.track : "key";
      const targetScope = args.targetScope === "global" || args.targetScope === "project" ? args.targetScope : track === "key" ? "project" : "global";
      const res = exportMemoryEntryToNativeRule(this.dataDir, {
        track,
        entryId: String(args.entryId || ""),
        targetScope,
        ruleSlug: typeof args.ruleSlug === "string" ? args.ruleSlug : void 0,
        workspacePath: ws,
        projectMeta: proj
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : void 0,
        isError: !res.ok
      };
    }
    if (action === "import_rule_to_memory") {
      const targetTrack = args.targetTrack === "memory" ? "memory" : "key";
      const res = importNativeRuleToCleanMemory(this.dataDir, {
        filePath: String(args.filePath || ""),
        targetTrack,
        workspacePath: ws,
        removeRuleFile: Boolean(args.removeRuleFile)
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : void 0,
        isError: !res.ok
      };
    }
    return { content: [{ type: "text", text: `Unknown app_rules_action: ${action}` }], isError: true };
  }
  async execAppSkillAction(args) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : void 0,
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : void 0;
    const bootstrapArgs = {
      projectId: proj?.id,
      conversationId: convIdArg,
      followActive: args.followActive
    };
    if (action === "create_direct") {
      const scope = args.scope === "global" ? "global" : "project";
      const res = createDirectSkill(this.dataDir, {
        name: String(args.name || ""),
        description: String(args.description || ""),
        body: typeof args.body === "string" ? args.body : void 0,
        scope,
        workspacePath: ws,
        extraFiles: Array.isArray(args.extraFiles) ? args.extraFiles : void 0
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? {
          createdSkillDir: res.skillDir,
          ...await this.buildBootstrapPayload(bootstrapArgs)
        } : void 0,
        isError: !res.ok
      };
    }
    if (action === "delete_skill") {
      const scope = args.scope === "global" ? "global" : "project";
      const res = deleteUserSkill(this.dataDir, {
        name: String(args.name || ""),
        scope,
        workspacePath: ws
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : void 0,
        isError: !res.ok
      };
    }
    if (action === "manage_subfile") {
      const subAction = args.subAction === "delete" ? "delete" : "write";
      const res = manageSkillSubfile(
        String(args.dirPath || ""),
        String(args.relPath || ""),
        subAction,
        typeof args.content === "string" ? args.content : ""
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? {
          files: listSkillFilesTree(String(args.dirPath || "")),
          ...await this.buildBootstrapPayload(bootstrapArgs)
        } : void 0,
        isError: !res.ok
      };
    }
    if (action === "approve") {
      const res = approvePendingSkill(
        this.dataDir,
        String(args.name || ""),
        args.targetScope === "project" || args.targetScope === "global" ? args.targetScope : void 0,
        ws
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok
      };
    }
    if (action === "reject") {
      const res = rejectPendingSkill(this.dataDir, String(args.name || ""));
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok
      };
    }
    if (action === "toggle") {
      const scope = args.scope === "global" ? "global" : "project";
      const res = toggleSkillEnabled(
        this.dataDir,
        String(args.name || ""),
        scope,
        Boolean(args.enable),
        ws
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok
      };
    }
    if (action === "migrate") {
      const fromScope = args.fromScope === "global" ? "global" : "project";
      const toScope = fromScope === "project" ? "global" : "project";
      const res = migrateSkillScope(
        this.dataDir,
        String(args.name || ""),
        fromScope,
        toScope,
        ws,
        Boolean(args.move)
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok
      };
    }
    if (action === "fork_to_project" || action === "fork_to_scope") {
      const targetScope = args.targetScope === "global" ? "global" : "project";
      const res = forkSkillToScope(this.dataDir, {
        name: String(args.name || ""),
        newName: typeof args.newName === "string" ? args.newName : void 0,
        sourceDirPath: String(args.dirPath || ""),
        targetScope,
        workspacePath: ws
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? {
          forkedDir: res.destDir,
          ...await this.buildBootstrapPayload(bootstrapArgs)
        } : void 0,
        isError: !res.ok
      };
    }
    if (action === "list_files") {
      const files = listSkillFilesTree(String(args.dirPath || ""));
      return { content: [{ type: "text", text: "ok" }], structuredContent: { files } };
    }
    if (action === "read_file") {
      const content = readSkillTextFile(String(args.dirPath || ""), String(args.relPath || "SKILL.md"));
      return { content: [{ type: "text", text: "ok" }], structuredContent: { content } };
    }
    if (action === "write_file") {
      writeSkillTextFile(
        String(args.dirPath || ""),
        String(args.relPath || "SKILL.md"),
        String(args.content || "")
      );
      return {
        content: [{ type: "text", text: "Saved" }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs)
      };
    }
    return { content: [{ type: "text", text: `Unknown app_skill_action: ${action}` }], isError: true };
  }
  async execAppTodoAction(args) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : void 0,
      typeof args.workspacePath === "string" ? args.workspacePath : void 0
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : void 0;
    if (action === "add") {
      addTodoItem(args.track || (ws ? "project" : "work"), this.dataDir, {
        text: String(args.text || ""),
        quadrant: args.quadrant || null,
        due: typeof args.due === "string" && args.due ? args.due : null,
        cat: typeof args.cat === "string" && args.cat ? args.cat : null,
        workspacePath: ws,
        projectMeta: proj
      });
    } else if (action === "update") {
      updateTodoById(
        this.dataDir,
        String(args.id || ""),
        {
          status: typeof args.status === "string" ? args.status : void 0,
          text: typeof args.text === "string" ? args.text : void 0,
          quadrant: args.quadrant !== void 0 ? args.quadrant : void 0,
          due: args.due !== void 0 ? args.due : void 0
        },
        { workspacePath: ws, projectMeta: proj }
      );
    } else if (action === "remove") {
      removeTodoById(this.dataDir, String(args.id || ""), { workspacePath: ws, projectMeta: proj });
    }
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: await this.buildBootstrapPayload({
        projectId: proj?.id,
        conversationId: convIdArg,
        followActive: args.followActive
      })
    };
  }
  async execAppSystemAction(args) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : void 0,
      void 0
    );
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : void 0;
    if (action === "update_settings") {
      const patch = args.patch || {};
      saveSettings(this.dataDir, patch);
      this.sendNotification("notifications/tools/list_changed");
      return {
        content: [{ type: "text", text: "Settings saved" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
      };
    }
    if (action === "export_backup") {
      const report = exportMemoryBundle(this.dataDir, {
        outputPath: typeof args.outputPath === "string" ? args.outputPath : void 0,
        activeProject: proj
      });
      return {
        content: [{ type: "text", text: report.message }],
        structuredContent: {
          backupReport: report,
          ...await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
        },
        isError: !report.ok
      };
    }
    if (action === "import_backup") {
      const report = importMemoryBundle({
        dataDir: this.dataDir,
        sourcePath: String(args.sourcePath || ""),
        activeWorkspacePath: proj?.path || null
      });
      return {
        content: [{ type: "text", text: report.message }],
        structuredContent: {
          importReport: report,
          ...await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })
        },
        isError: !report.ok
      };
    }
    return { content: [{ type: "text", text: `Unknown system action: ${action}` }], isError: true };
  }
  async handleJsonRpcMessage(msg) {
    const msgId = msg.id;
    const method = String(msg.method || "");
    const params = msg.params && typeof msg.params === "object" ? msg.params : {};
    if (msgId === void 0 || msgId === null) {
      return null;
    }
    if (method === "initialize") {
      const reqProto = String(params.protocolVersion || "2025-03-26");
      const protocolVersion = SUPPORTED_PROTOCOLS.has(reqProto) ? reqProto : "2025-03-26";
      return {
        jsonrpc: "2.0",
        id: msgId,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: true },
            resources: { subscribe: false, listChanged: false }
          },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION }
        }
      };
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id: msgId, result: {} };
    }
    if (method === "resources/list") {
      return {
        jsonrpc: "2.0",
        id: msgId,
        result: {
          resources: [
            {
              uri: APP_URI,
              name: "Memory Harness Workbench",
              description: "5-track memory, skill lifecycle, 3-lane trajectory & orchestration UI",
              mimeType: APP_MIME,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      };
    }
    if (method === "resources/read") {
      const uri = String(params.uri || "");
      if (uri !== APP_URI) {
        return {
          jsonrpc: "2.0",
          id: msgId,
          error: { code: -32002, message: `Resource not found: ${uri}` }
        };
      }
      if (!fs11.existsSync(this.appHtmlPath)) {
        return {
          jsonrpc: "2.0",
          id: msgId,
          error: { code: -32603, message: `Missing UI HTML at ${this.appHtmlPath}` }
        };
      }
      const html = fs11.readFileSync(this.appHtmlPath, "utf8");
      return {
        jsonrpc: "2.0",
        id: msgId,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: APP_MIME,
              text: html,
              _meta: { ui: { prefersBorder: false } }
            }
          ]
        }
      };
    }
    if (method === "resources/templates/list") {
      return { jsonrpc: "2.0", id: msgId, result: { resourceTemplates: [] } };
    }
    if (method === "prompts/list") {
      return { jsonrpc: "2.0", id: msgId, result: { prompts: [] } };
    }
    if (method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: msgId,
        result: { tools: this.getToolsList() }
      };
    }
    if (method === "tools/call") {
      const tName = String(params.name || "");
      const tArgs = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
      const tMeta = params._meta && typeof params._meta === "object" ? params._meta : void 0;
      const res = await this.handleToolCall(tName, tArgs, tMeta);
      return { jsonrpc: "2.0", id: msgId, result: res };
    }
    return {
      jsonrpc: "2.0",
      id: msgId,
      error: { code: -32601, message: `Method not found: ${method}` }
    };
  }
  sendPayload(payload, forceContentLength) {
    const json = JSON.stringify(payload);
    const useCl = forceContentLength !== void 0 ? forceContentLength : this.useContentLength;
    if (useCl) {
      const bytes = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${bytes}\r
\r
${json}`);
    } else {
      process.stdout.write(`${json}
`);
    }
  }
  sendNotification(method, params) {
    try {
      this.sendPayload({ jsonrpc: "2.0", method, params: params || {} });
    } catch {
    }
  }
  startStdio() {
    let buffer = Buffer.alloc(0);
    const dispatch = async (rawJson, isCl) => {
      this.useContentLength = isCl;
      try {
        const parsed = JSON.parse(rawJson);
        const resp = await this.handleJsonRpcMessage(parsed);
        if (resp) this.sendPayload(resp, isCl);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.sendPayload(
          { jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${msg}` } },
          isCl
        );
      }
    };
    const drain = () => {
      while (buffer.length > 0) {
        let off = 0;
        while (off < buffer.length && (buffer[off] === 32 || buffer[off] === 9 || buffer[off] === 10 || buffer[off] === 13)) {
          off++;
        }
        if (off > 0) buffer = buffer.subarray(off);
        if (buffer.length === 0) break;
        const probe = buffer.subarray(0, 16).toString("latin1").toLowerCase();
        if (probe.startsWith("content-length:") || probe.startsWith("content-type:")) {
          const scan = buffer.subarray(0, Math.min(buffer.length, 16384)).toString("latin1");
          const sep = /\r?\n\r?\n/.exec(scan);
          if (!sep) break;
          const clMatch = /^content-length:\s*(\d+)/im.exec(scan.slice(0, sep.index));
          if (!clMatch) {
            buffer = buffer.subarray(sep.index + sep[0].length);
            continue;
          }
          const len = Number(clMatch[1]);
          const bodyStart = sep.index + sep[0].length;
          if (buffer.length < bodyStart + len) break;
          const body = buffer.subarray(bodyStart, bodyStart + len).toString("utf8");
          buffer = buffer.subarray(bodyStart + len);
          void dispatch(body, true);
          continue;
        }
        const nl = buffer.indexOf(10);
        if (nl === -1) break;
        const line = buffer.subarray(0, nl).toString("utf8").trim();
        buffer = buffer.subarray(nl + 1);
        if (line) void dispatch(line, false);
      }
    };
    process.stdin.on("data", (chunk) => {
      const b = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
      buffer = buffer.length === 0 ? b : Buffer.concat([buffer, b]);
      drain();
    });
    process.stdin.on("end", () => {
      const rem = buffer.toString("utf8").trim();
      buffer = Buffer.alloc(0);
      if (rem && rem.startsWith("{")) {
        void dispatch(rem, false);
      }
    });
  }
};
function parseCliDataDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--data-dir=")) return a.slice("--data-dir=".length);
    if (a === "--data-dir" && argv[i + 1]) return argv[i + 1];
  }
  return void 0;
}
var isEntryPoint = typeof process !== "undefined" && Array.isArray(process.argv) && process.argv[1] && (process.argv[1].endsWith("mcp-server.mjs") || process.argv[1].endsWith("mcp-server.ts"));
if (isEntryPoint) {
  const dataDir = resolveDataDir(parseCliDataDir(process.argv.slice(2)));
  const server = new MemoryHarnessServer(dataDir);
  server.startStdio();
}
export {
  APP_MIME,
  APP_URI,
  MemoryHarnessServer
};
