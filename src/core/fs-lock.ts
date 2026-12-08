import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { HarnessSettings, StateMeta } from "./types";

const STALE_LOCK_MS = 10_000;
const LOCK_TIMEOUT_MS = 5_000;
const LOCK_SPIN_MS = 15;
const SLEEP_BUF = new Int32Array(new SharedArrayBuffer(4));

export function getHomeDir(): string {
  if (process.platform === "win32") {
    const driveHome =
      process.env.HOMEDRIVE && process.env.HOMEPATH
        ? `${process.env.HOMEDRIVE}${process.env.HOMEPATH}`
        : "";
    return process.env.USERPROFILE || driveHome || process.env.HOME || os.homedir();
  }
  return process.env.HOME || process.env.USERPROFILE || os.homedir();
}

export function resolveDataDir(cliArg?: string | null): string {
  const candidates = [
    cliArg,
    process.env.MEMORY_HARNESS_DATA_DIR,
    process.env.PLUGIN_DATA,
    process.env.ANTIGRAVITY_PLUGIN_DATA,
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
    "memory-harness",
  );
  fs.mkdirSync(fallback, { recursive: true });
  return fallback;
}

export function getGeminiConfigDir(): string {
  if (process.env.GEMINI_HOME?.trim()) {
    return path.join(path.resolve(expandTilde(process.env.GEMINI_HOME.trim())), "config");
  }
  return path.join(getHomeDir(), ".gemini", "config");
}

export function getBrainRoot(): string {
  return path.join(getHomeDir(), ".gemini", "antigravity", "brain");
}

export function expandTilde(input: string): string {
  if (input === "~") return getHomeDir();
  if (input.startsWith("~/") || input.startsWith("~\\")) {
    return path.join(getHomeDir(), input.slice(2));
  }
  return input;
}

export function canonicalizePath(inputPath: string): string {
  const expanded = expandTilde(inputPath.trim());
  let resolved: string;
  try {
    resolved = fs.existsSync(expanded)
      ? fs.realpathSync.native(expanded)
      : path.resolve(expanded);
  } catch {
    resolved = path.resolve(expanded);
  }
  if (process.platform === "win32") {
    if (/^[a-z]:/i.test(resolved)) {
      resolved = resolved[0]!.toUpperCase() + resolved.slice(1);
    }
    if (resolved.length > 3 && (resolved.endsWith("\\") || resolved.endsWith("/"))) {
      resolved = resolved.replace(/[\\/]+$/, "");
    }
  } else if (resolved.length > 1 && resolved.endsWith("/")) {
    resolved = resolved.slice(0, -1);
  }
  return resolved;
}

function sleepSync(ms: number): void {
  try {
    Atomics.wait(SLEEP_BUF, 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // busy fallback only if Atomics.wait unsupported
    }
  }
}

export function withLockSync<T>(lockDir: string, fn: () => T): T {
  fs.mkdirSync(lockDir, { recursive: true });
  const lockFile = path.join(lockDir, ".harness.lock");
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  let acquired = false;

  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(lockFile, "wx");
      try {
        fs.writeFileSync(fd, `${process.pid}\n${Date.now()}\n`, "utf8");
      } finally {
        fs.closeSync(fd);
      }
      acquired = true;
      break;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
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
        // Lock removed concurrently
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
      // Best-effort unlock
    }
  }
}

export function atomicWriteTextSync(filePath: string, content: string): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, "utf8");
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      fs.renameSync(tmpPath, filePath);
      return;
    } catch (err: unknown) {
      const code = (err as NodeJS.ErrnoException | undefined)?.code;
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
      // Ignore cleanup errors
    }
  }
}

export function atomicWriteJsonSync(filePath: string, data: unknown): void {
  atomicWriteTextSync(filePath, JSON.stringify(data, null, 2) + "\n");
}

export function readJsonSafeSync<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as T;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function backupDriftedFileSync(filePath: string): string | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const bakPath = `${filePath}.bak.${stamp}`;
    fs.copyFileSync(filePath, bakPath);
    return bakPath;
  } catch {
    return null;
  }
}

export const DEFAULT_SETTINGS: HarnessSettings = {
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
  translationModel: "",
};

export function loadSettings(dataDir: string): HarnessSettings {
  const raw = readJsonSafeSync<Partial<HarnessSettings>>(
    path.join(dataDir, "settings.json"),
    {},
  );
  const merged: HarnessSettings = { ...DEFAULT_SETTINGS };
  if (typeof raw.autoJournalEnabled === "boolean") merged.autoJournalEnabled = raw.autoJournalEnabled;
  if (typeof raw.reviewEnabled === "boolean") merged.reviewEnabled = raw.reviewEnabled;
  if (typeof raw.reviewInterval === "number" && Number.isFinite(raw.reviewInterval)) {
    merged.reviewInterval = Math.max(1, Math.min(100, Math.trunc(raw.reviewInterval)));
  }
  if (typeof raw.keyBranchFilter === "boolean") merged.keyBranchFilter = raw.keyBranchFilter;
  if (typeof raw.snapshotMaxBytes === "number" && Number.isFinite(raw.snapshotMaxBytes)) {
    merged.snapshotMaxBytes = Math.max(1500, Math.min(24000, Math.trunc(raw.snapshotMaxBytes)));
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

export function saveSettings(
  dataDir: string,
  patch: Partial<HarnessSettings>,
): HarnessSettings {
  return withLockSync(dataDir, () => {
    const current = loadSettings(dataDir);
    const next: HarnessSettings = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined) {
        (next as unknown as Record<string, unknown>)[k] = v;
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

export function loadStateMeta(dataDir: string): StateMeta {
  return readJsonSafeSync<StateMeta>(path.join(dataDir, "state_meta.json"), {
    globalRevision: 1,
    projectRevisions: {},
    updatedAt: new Date().toISOString(),
  });
}

export function bumpStateRevision(dataDir: string, projectId?: string | null): StateMeta {
  return withLockSync(dataDir, () => {
    const meta = loadStateMeta(dataDir);
    meta.globalRevision = (meta.globalRevision || 1) + 1;
    if (projectId) {
      meta.projectRevisions[projectId] = (meta.projectRevisions[projectId] || 1) + 1;
    }
    meta.updatedAt = new Date().toISOString();
    atomicWriteJsonSync(path.join(dataDir, "state_meta.json"), meta);
    return meta;
  });
}

export function todayDateStr(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function nowDateTimeStr(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${todayDateStr(date)} ${hh}:${mm}`;
}

export function nowTimeStr(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}
