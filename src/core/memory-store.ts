import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteJsonSync,
  atomicWriteTextSync,
  backupDriftedFileSync,
  bumpStateRevision,
  loadSettings,
  loadStateMeta,
  nowDateTimeStr,
  nowTimeStr,
  readJsonSafeSync,
  todayDateStr,
  withLockSync,
} from "./fs-lock";
import { detectGitBranch, getProjectMemoryDir, getProjectMetaById, resolveProjectIdentity } from "./git-utils";
import { readTodosFromTrack } from "./todo-store";
import type {
  ArchiveTrack,
  MemoryTrack,
  ParsedMemoryEntry,
  ProjectMeta,
  SessionState,
  SuggestionItem,
  SuggestionTarget,
  TodoQuadrant,
} from "./types";

export const ENTRY_DELIMITER = "\n§\n";

const MEMORY_FILE_HEADER =
  "<!-- Memory Harness Structured Track (entries separated by § on its own line; edit via UI or preserve § delimiters) -->\n\n";

const ID_PREFIX_RE = /^\[id:([0-9a-f]{8})\]\s*/i;
const DATE_PREFIX_RE = /^\[(\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?|\d{1,2}:\d{2}(?::\d{2})?)\]\s*/;
const GIT_TAG_RE = /^\[git\s+([^\]]+)\]\s*/i;
const BRANCH_TAG_RE = /^\[branch:([^\]]*)\]\s*/i;
const PROJECT_TAG_RE = /^\[proj:([^\]]+)\]\s*/i;
const SUMMARY_TAG_RE = /^\[summary:([^\]]*)\]\s*/i;

export function shortIdFromText(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex").slice(0, 8);
}

export function randomHex8(): string {
  return crypto.randomBytes(4).toString("hex");
}

function stripLeadingHtmlComment(raw: string): string {
  const trimmed = raw.trimStart();
  if (!trimmed.startsWith("<!--")) return raw;
  const endIdx = trimmed.indexOf("-->");
  if (endIdx === -1) return raw;
  return trimmed.slice(endIdx + 3).trimStart();
}

export function parseSingleEntry(rawBlock: string): ParsedMemoryEntry | null {
  const raw = rawBlock.trim();
  if (!raw) return null;

  let rest = raw;
  let id = "";
  let date: string | null = null;
  const gitBranches: string[] = [];
  let projectLabel: string | null = null;
  let branches: string[] | null = null;
  let summary: string | null = null;

  const idMatch = ID_PREFIX_RE.exec(rest);
  if (idMatch) {
    id = idMatch[1]!.toLowerCase();
    rest = rest.slice(idMatch[0].length);
  }

  const dateMatch = DATE_PREFIX_RE.exec(rest);
  if (dateMatch) {
    date = dateMatch[1]!;
    rest = rest.slice(dateMatch[0].length);
  }

  // Consume optional ordered metadata tags
  for (let i = 0; i < 8; i++) {
    let consumed = false;
    const gitMatch = GIT_TAG_RE.exec(rest);
    if (gitMatch) {
      gitBranches.push(gitMatch[1]!.trim());
      rest = rest.slice(gitMatch[0].length);
      consumed = true;
      continue;
    }
    const brMatch = BRANCH_TAG_RE.exec(rest);
    if (brMatch) {
      const list = brMatch[1]!
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      branches = list.length > 0 ? list : null;
      rest = rest.slice(brMatch[0].length);
      consumed = true;
      continue;
    }
    const projMatch = PROJECT_TAG_RE.exec(rest);
    if (projMatch) {
      projectLabel = projMatch[1]!.trim() || null;
      rest = rest.slice(projMatch[0].length);
      consumed = true;
      continue;
    }
    const sumMatch = SUMMARY_TAG_RE.exec(rest);
    if (sumMatch) {
      summary = sumMatch[1]!.trim() || null;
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
    raw,
  };
}

export function serializeEntry(entry: {
  id: string;
  date?: string | null;
  gitBranches?: string[];
  branches?: string[] | null;
  projectLabel?: string | null;
  summary?: string | null;
  body: string;
}): string {
  const tags: string[] = [`[id:${entry.id}]`];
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

export function parseMemoryText(rawText: string): ParsedMemoryEntry[] {
  const body = stripLeadingHtmlComment(rawText).trim();
  if (!body) return [];
  const blocks = body
    .split(/\r?\n§\r?\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out: ParsedMemoryEntry[] = [];
  for (const blk of blocks) {
    const parsed = parseSingleEntry(blk);
    if (parsed && (parsed.body || parsed.summary)) {
      out.push(parsed);
    }
  }
  return out;
}

export function serializeMemoryEntries(
  entries: ParsedMemoryEntry[],
  withHeader = true,
): string {
  if (entries.length === 0) {
    return withHeader ? MEMORY_FILE_HEADER : "";
  }
  const joined = entries.map((e) => e.raw.trim()).join(ENTRY_DELIMITER) + "\n";
  return withHeader ? `${MEMORY_FILE_HEADER}${joined}` : joined;
}

export function autoSummary(entry: ParsedMemoryEntry, maxLen = 90): string {
  if (entry.summary) return entry.summary;
  const firstLine = entry.body.split(/\r?\n/)[0]?.trim() || entry.body;
  return firstLine.length <= maxLen ? firstLine : firstLine.slice(0, maxLen - 1) + "…";
}

export function computeBigramJaccard(a: string, b: string): number {
  const tokenize = (input: string): Set<string> => {
    const norm = input.toLowerCase().replace(/\s+/g, " ").trim();
    const tokens = new Set<string>();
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

export function resolveTrackFilePath(
  track: MemoryTrack | ArchiveTrack,
  dataDir: string,
  opts?: {
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    date?: string | null;
  },
): string {
  const globalDir = path.join(dataDir, "global");
  switch (track) {
    case "user":
      return path.join(globalDir, "USER.md");
    case "user-archive":
      return path.join(globalDir, "USER-archive.md");
    case "memory":
      return path.join(globalDir, "MEMORY.md");
    case "memory-archive":
      return path.join(globalDir, "MEMORY-archive.md");
    case "daily": {
      const d = opts?.date?.trim() || todayDateStr();
      return path.join(dataDir, "daily", `${d}.md`);
    }
    case "todo-archive":
      return path.join(globalDir, "TODO-archive.md");
    case "key":
    case "key-archive":
    case "project": {
      const meta =
        opts?.projectMeta ||
        (opts?.workspacePath ? resolveProjectIdentity(opts.workspacePath, dataDir) : null);
      if (!meta) {
        throw new Error(`Track '${track}' requires a valid workspacePath or projectId`);
      }
      const pDir = getProjectMemoryDir(meta, dataDir);
      if (track === "key") return path.join(pDir, "KEY.md");
      if (track === "key-archive") return path.join(pDir, "KEY-archive.md");
      return path.join(pDir, "PROJECT_LOG.md");
    }
  }
}

export function readTrackEntries(
  track: MemoryTrack | ArchiveTrack,
  dataDir: string,
  opts?: {
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    date?: string | null;
  },
): { filePath: string; entries: ParsedMemoryEntry[]; raw: string } {
  const filePath = resolveTrackFilePath(track, dataDir, opts);
  if (!fs.existsSync(filePath)) {
    return { filePath, entries: [], raw: "" };
  }
  const raw = fs.readFileSync(filePath, "utf8");
  return { filePath, entries: parseMemoryText(raw), raw };
}

function assertNoDriftBeforeRewrite(filePath: string, raw: string, parsed: ParsedMemoryEntry[]): void {
  const stripped = stripLeadingHtmlComment(raw).trim();
  if (!stripped) return;
  if (parsed.length === 0) {
    const bak = backupDriftedFileSync(filePath);
    throw new Error(
      `Drift guard refused rewrite of ${filePath} (unparseable non-empty file${bak ? `; backed up to ${bak}` : ""})`,
    );
  }
}

export function stripModelTags(content: string): string {
  return content
    .replace(/^(?:\[id:[0-9a-f]{8}\]\s*)+/i, "")
    .replace(/^(?:\[\d{4}-\d{2}-\d{2}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\]\s*)+/, "")
    .replace(/^(?:\[git\s+[^\]]+\]\s*)+/gi, "")
    .trim();
}

export function addTrackEntry(
  track: MemoryTrack | ArchiveTrack,
  dataDir: string,
  input: {
    content: string;
    summary?: string | null;
    branches?: string[] | null;
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    date?: string | null;
    gitBranch?: string | null;
    skipDedup?: boolean;
    preserveId?: string;
    preserveDate?: string;
  },
): { ok: boolean; entry: ParsedMemoryEntry; deduplicated: boolean; filePath: string } {
  const meta =
    input.projectMeta ||
    (input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null);
  const filePath = resolveTrackFilePath(track, dataDir, {
    workspacePath: input.workspacePath,
    projectMeta: meta,
    date: input.date,
  });
  const lockDir = path.dirname(filePath);

  return withLockSync(lockDir, () => {
    const raw = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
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

    const gitBranch =
      input.gitBranch !== undefined
        ? input.gitBranch
        : input.workspacePath
          ? detectGitBranch(input.workspacePath)
          : meta?.path
            ? detectGitBranch(meta.path)
            : null;

    const rawEntry = serializeEntry({
      id,
      date: stamp,
      gitBranches:
        (track === "project" || track === "daily") && gitBranch ? [gitBranch] : undefined,
      projectLabel: track === "daily" && meta ? meta.name : undefined,
      branches: track === "key" ? input.branches || null : undefined,
      summary: input.summary || null,
      body: cleanBody,
    });
    const parsedNew = parseSingleEntry(rawEntry)!;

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

export function updateTrackEntry(
  track: MemoryTrack | ArchiveTrack,
  dataDir: string,
  entryId: string,
  patch: {
    content?: string;
    summary?: string | null;
    branches?: string[] | null;
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    date?: string | null;
  },
): { ok: boolean; entry?: ParsedMemoryEntry; message: string } {
  const meta =
    patch.projectMeta ||
    (patch.workspacePath ? resolveProjectIdentity(patch.workspacePath, dataDir) : null);
  const filePath = resolveTrackFilePath(track, dataDir, {
    workspacePath: patch.workspacePath,
    projectMeta: meta,
    date: patch.date,
  });
  if (!fs.existsSync(filePath)) {
    return { ok: false, message: `Track file not found: ${filePath}` };
  }
  return withLockSync(path.dirname(filePath), () => {
    const raw = fs.readFileSync(filePath, "utf8");
    const entries = parseMemoryText(raw);
    assertNoDriftBeforeRewrite(filePath, raw, entries);
    const idx = entries.findIndex((e) => e.id === entryId);
    if (idx === -1) {
      return { ok: false, message: `Entry ${entryId} not found in ${track}` };
    }
    const cur = entries[idx]!;
    const updatedRaw = serializeEntry({
      id: cur.id,
      date: cur.date,
      gitBranches: cur.gitBranches,
      projectLabel: cur.projectLabel,
      branches: patch.branches !== undefined ? patch.branches : cur.branches,
      summary: patch.summary !== undefined ? patch.summary : cur.summary,
      body: patch.content !== undefined ? stripModelTags(patch.content) : cur.body,
    });
    const updatedParsed = parseSingleEntry(updatedRaw)!;
    entries[idx] = updatedParsed;
    atomicWriteTextSync(filePath, serializeMemoryEntries(entries, true));
    if (track === "user" || track === "memory" || track === "key") {
      bumpStateRevision(dataDir, meta?.id);
    }
    return { ok: true, entry: updatedParsed, message: "Updated" };
  });
}

export function removeTrackEntry(
  track: MemoryTrack | ArchiveTrack,
  dataDir: string,
  entryId: string,
  opts?: {
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    date?: string | null;
  },
): { ok: boolean; removed?: ParsedMemoryEntry; message: string } {
  const meta =
    opts?.projectMeta ||
    (opts?.workspacePath ? resolveProjectIdentity(opts.workspacePath, dataDir) : null);
  const filePath = resolveTrackFilePath(track, dataDir, {
    workspacePath: opts?.workspacePath,
    projectMeta: meta,
    date: opts?.date,
  });
  if (!fs.existsSync(filePath)) {
    return { ok: false, message: `Track file not found: ${filePath}` };
  }
  return withLockSync(path.dirname(filePath), () => {
    const raw = fs.readFileSync(filePath, "utf8");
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

export function moveEntryBetweenTrackAndArchive(
  fromTrack: "user" | "memory" | "key" | "user-archive" | "memory-archive" | "key-archive",
  dataDir: string,
  entryId: string,
  opts?: { workspacePath?: string | null; projectMeta?: ProjectMeta | null },
): { ok: boolean; message: string; toTrack?: string } {
  const pairMap: Record<string, MemoryTrack | ArchiveTrack> = {
    user: "user-archive",
    "user-archive": "user",
    memory: "memory-archive",
    "memory-archive": "memory",
    key: "key-archive",
    "key-archive": "key",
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
    preserveDate: rem.removed.date || undefined,
  });
  return { ok: true, toTrack, message: `Moved entry ${entryId} from ${fromTrack} to ${toTrack}` };
}

/**
 * Promotes a project-specific KEY.md fact into global shared MEMORY.md,
 * or scopes down a global MEMORY.md fact into the active project's KEY.md.
 */
export function promoteOrDemoteMemoryEntry(
  dataDir: string,
  input: {
    fromTrack: "key" | "memory";
    entryId: string;
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    copyOnly?: boolean;
  },
): { ok: boolean; toTrack: "key" | "memory"; message: string } {
  const toTrack: "key" | "memory" = input.fromTrack === "key" ? "memory" : "key";
  const meta =
    input.projectMeta ||
    (input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null);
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
    preserveDate: targetEntry.date || undefined,
  });

  if (!input.copyOnly) {
    removeTrackEntry(input.fromTrack, dataDir, input.entryId, { projectMeta: meta });
  }

  return {
    ok: true,
    toTrack,
    message:
      toTrack === "memory"
        ? `Promoted #${input.entryId} to global shared memory (MEMORY.md)${addRes.deduplicated ? " (merged with existing global memory)" : ""}`
        : `Moved #${input.entryId} to project "${meta.name}" memory (KEY.md)${addRes.deduplicated ? " (merged with existing project memory)" : ""}`,
  };
}

export function listDailyLogDates(dataDir: string): string[] {
  const dailyDir = path.join(dataDir, "daily");
  if (!fs.existsSync(dailyDir)) return [];
  return fs
    .readdirSync(dailyDir)
    .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
    .map((f) => f.slice(0, 10))
    .sort()
    .reverse();
}

export function queryMemoryEntries(
  track: MemoryTrack | ArchiveTrack,
  dataDir: string,
  opts: {
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
    filter?: string;
    branch?: string | null;
    since?: string;
    until?: string;
    date?: string;
    recent?: boolean;
    limit?: number;
  } = {},
): ParsedMemoryEntry[] {
  const collectDailyDates = (): string[] => {
    const dailyDir = path.join(dataDir, "daily");
    if (!fs.existsSync(dailyDir)) return [];
    return fs
      .readdirSync(dailyDir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.md$/.test(f))
      .map((f) => f.slice(0, 10))
      .sort()
      .reverse();
  };

  let entries: ParsedMemoryEntry[] = [];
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
    entries = entries.filter((e) => !e.date || e.date.slice(0, 10) >= opts.since!);
  }
  if (opts.until && track !== "daily") {
    entries = entries.filter((e) => !e.date || e.date.slice(0, 10) <= opts.until!);
  }
  if (opts.filter && opts.filter.trim()) {
    const q = opts.filter.trim().toLowerCase();
    entries = entries.filter(
      (e) =>
        e.body.toLowerCase().includes(q) ||
        (e.summary && e.summary.toLowerCase().includes(q)) ||
        e.id.toLowerCase().includes(q),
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

// ---------------------------------------------------------------------------
// Suggestions Quarantine Queue
// ---------------------------------------------------------------------------

function getSuggestionsPath(dataDir: string): string {
  return path.join(dataDir, "suggestions.json");
}

export function listSuggestions(
  dataDir: string,
  filter?: { kind?: "memory" | "todo"; projectId?: string | null },
): SuggestionItem[] {
  const data = readJsonSafeSync<{ items?: SuggestionItem[] }>(getSuggestionsPath(dataDir), {});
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

export function proposeSuggestion(
  dataDir: string,
  input: {
    kind: "memory" | "todo";
    target: SuggestionTarget;
    content: string;
    summary?: string;
    branches?: string[] | null;
    quadrant?: TodoQuadrant | null;
    due?: string | null;
    cat?: string | null;
    workspacePath?: string | null;
    reason?: string;
  },
): { item: SuggestionItem; deduplicated: boolean } {
  const cleanContent = stripModelTags(input.content);
  if (!cleanContent) {
    throw new Error("Suggestion content cannot be empty");
  }
  const meta = input.workspacePath
    ? resolveProjectIdentity(input.workspacePath, dataDir)
    : null;

  return withLockSync(dataDir, () => {
    const filePath = getSuggestionsPath(dataDir);
    const data = readJsonSafeSync<{ items?: SuggestionItem[] }>(filePath, {});
    const items = Array.isArray(data.items) ? data.items : [];
    const now = new Date().toISOString();

    const existing = items.find(
      (item) =>
        item.kind === input.kind &&
        item.target === input.target &&
        (item.projectId || null) === (meta?.id || null) &&
        computeBigramJaccard(item.content, cleanContent) >= 0.72,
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

    const item: SuggestionItem = {
      id: randomHex8(),
      kind: input.kind,
      target: input.target,
      content: cleanContent,
      summary: input.summary?.trim() || undefined,
      branches: input.branches || null,
      quadrant: input.quadrant || null,
      due: input.due || null,
      cat: input.cat || null,
      projectId: meta?.id || null,
      projectName: meta?.name || null,
      workspacePath: meta?.path || input.workspacePath || null,
      reason: input.reason?.trim() || undefined,
      count: 1,
      createdAt: now,
      updatedAt: now,
    };
    items.push(item);
    atomicWriteJsonSync(filePath, { items });
    return { item, deduplicated: false };
  });
}

export function rejectSuggestion(dataDir: string, id: string): boolean {
  return withLockSync(dataDir, () => {
    const filePath = getSuggestionsPath(dataDir);
    const data = readJsonSafeSync<{ items?: SuggestionItem[] }>(filePath, {});
    const items = Array.isArray(data.items) ? data.items : [];
    const next = items.filter((i) => i.id !== id);
    if (next.length === items.length) return false;
    atomicWriteJsonSync(filePath, { items: next });
    return true;
  });
}

export function consumeSuggestion(
  dataDir: string,
  id: string,
): SuggestionItem | null {
  return withLockSync(dataDir, () => {
    const filePath = getSuggestionsPath(dataDir);
    const data = readJsonSafeSync<{ items?: SuggestionItem[] }>(filePath, {});
    const items = Array.isArray(data.items) ? data.items : [];
    const idx = items.findIndex((i) => i.id === id);
    if (idx === -1) return null;
    const [item] = items.splice(idx, 1);
    atomicWriteJsonSync(filePath, { items });
    return item || null;
  });
}

// ---------------------------------------------------------------------------
// Session State, Prefix-Pinned Snapshot & Append-Only Delta
// ---------------------------------------------------------------------------

export function getSessionStatePath(dataDir: string, conversationId: string): string {
  const safe = conversationId.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return path.join(dataDir, "sessions", `${safe}.json`);
}

export function loadSessionState(
  dataDir: string,
  conversationId: string,
): SessionState | null {
  if (!conversationId) return null;
  return readJsonSafeSync<SessionState | null>(
    getSessionStatePath(dataDir, conversationId),
    null,
  );
}

export function saveSessionState(dataDir: string, state: SessionState): void {
  atomicWriteJsonSync(getSessionStatePath(dataDir, state.conversationId), state);
}

export function listRecordedSessions(dataDir: string): SessionState[] {
  const dir = path.join(dataDir, "sessions");
  if (!fs.existsSync(dir)) return [];
  const out: SessionState[] = [];
  for (const fname of fs.readdirSync(dir)) {
    if (!fname.endsWith(".json")) continue;
    const rec = readJsonSafeSync<SessionState | null>(path.join(dir, fname), null);
    if (rec && rec.conversationId) out.push(rec);
  }
  return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function formatEntryForContext(entry: ParsedMemoryEntry, compact: boolean): string {
  const branchTag = entry.branches ? `[branch:${entry.branches.join(",")}] ` : "";
  if (compact && (entry.summary || entry.body.length > 220)) {
    return `- [${entry.id}] ${branchTag}${autoSummary(entry, 120)} *(use \`memory\` tool \`get\`/\`list\` for full details)*`;
  }
  const singleLine = entry.body.replace(/\s*\r?\n\s*/g, " / ").trim();
  return `- [${entry.id}] ${branchTag}${singleLine}`;
}

export function buildSessionSnapshot(
  conversationId: string,
  workspacePath: string | null | undefined,
  dataDir: string,
): { text: string; state: SessionState } {
  const settings = loadSettings(dataDir);
  const stateMeta = loadStateMeta(dataDir);
  const projectMeta = workspacePath
    ? resolveProjectIdentity(workspacePath, dataDir)
    : null;
  const branch = projectMeta ? detectGitBranch(projectMeta.path) : null;

  const userEntries = readTrackEntries("user", dataDir).entries;
  const memEntries = readTrackEntries("memory", dataDir).entries;
  const allKeyEntries = projectMeta
    ? readTrackEntries("key", dataDir, { projectMeta }).entries
    : [];
  const keyEntries =
    settings.keyBranchFilter && branch
      ? allKeyEntries.filter((e) => !e.branches || e.branches.includes(branch))
      : allKeyEntries;

  const injectedIds: string[] = [];
  const sections: string[] = [];

  sections.push(
    `[Memory Harness Context]\nProject: ${projectMeta ? `${projectMeta.name} (${projectMeta.path})` : "(no workspace)"} | Git Branch: ${branch || "(none/detached)"}`,
  );

  const appendSection = (title: string, items: ParsedMemoryEntry[], compact: boolean) => {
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
      `### Project-Isolated Key Memory (${projectMeta.name}${branch ? ` · branch: ${branch}` : ""} · Never Bleeds to Other Repos)`,
      keyEntries,
      keyEntries.length > 12,
    );
  }

  if (settings.injectRecentProjectLog && projectMeta) {
    const recentLogs = readTrackEntries("project", dataDir, { projectMeta }).entries.slice(-3).reverse();
    if (recentLogs.length > 0) {
      sections.push(
        [
          `### Recent Project Progress (${projectMeta.name} Auto-Journal)`,
          ...recentLogs.map((l) => `- [${l.date || "recent"}] ${autoSummary(l, 120)}`),
        ].join("\n"),
      );
    }
    const openTodos = readTodosFromTrack("project", dataDir, { projectMeta })
      .items.filter((t) => t.status === "pending" || t.status === "doing" || t.status === "blocked")
      .slice(0, 5);
    if (openTodos.length > 0) {
      sections.push(
        [
          `### Active Project Todos (${openTodos.length})`,
          ...openTodos.map((t) => `- [${t.id}${t.quadrant ? ` ${t.quadrant}` : ""}] ${t.text.slice(0, 100)}`),
        ].join("\n"),
      );
    }
  }

  const disciplineSection = [
    "### Memory & Scope Isolation Discipline",
    "- Recall first: query `memory(action=\"list\", target=\"project\"|\"daily\"|\"key\")` before guessing project conventions or prior work; check `dtodo(action=\"list\")` at task boundaries.",
    "- End-of-turn journal & classification (`memory` tool):",
    "  - When a turn finishes meaningful coding, investigation, or decisions, log a concise 1-2 line summary via `memory(action=\"add\", target=\"project\")` (and `daily` for cross-project wrap-ups) or let the Stop hook auto-capture a concise fallback.",
    "  - `user`: Developer personal habits, communication preferences, editor/workflow choices.",
    "  - `memory`: Global cross-project universal facts & machine environment knowledge (OS, runtimes, global CLI rules).",
    "  - `key`: Strictly THIS project's architecture, ports, commands, constraints, and git-branch rules (project-isolated, never mix into global); propose durable insights via `memory(action=\"propose\")`.",
    "  - `skill_manage`: Propose `targetScope=\"project\"` (`.agents/skills`) for repo-specific workflows vs `targetScope=\"global\"` for universal engineering workflows.",
  ].join("\n");
  sections.push(disciplineSection);

  let text = sections.join("\n\n");
  if (Buffer.byteLength(text, "utf8") > settings.snapshotMaxBytes) {
    const compactSections: string[] = [sections[0]!];
    const pushCompact = (title: string, items: ParsedMemoryEntry[]) => {
      if (items.length === 0) return;
      compactSections.push(
        [title, ...items.map((item) => formatEntryForContext(item, true))].join("\n"),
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
  const state: SessionState = {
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
    updatedAt: Date.now(),
  };
  saveSessionState(dataDir, state);

  return { text, state };
}

export function collectNewEntriesDelta(
  session: SessionState,
  dataDir: string,
  extraNotices: string[] = [],
): { deltaText: string | null; updatedSession: SessionState } {
  const settings = loadSettings(dataDir);
  const stateMeta = loadStateMeta(dataDir);
  const projectMeta = session.projectId
    ? getProjectMetaById(session.projectId, dataDir)
    : session.workspacePath
      ? resolveProjectIdentity(session.workspacePath, dataDir)
      : null;
  const currentBranch = projectMeta ? detectGitBranch(projectMeta.path) : null;

  const branchChanged =
    Boolean(projectMeta) && currentBranch !== session.lastBranchNotified;
  const revChanged = stateMeta.globalRevision > session.lastHookDeltaRevision;

  const deltaLines: string[] = [];
  const injectedSet = new Set(session.injectedEntryIds || []);

  if (revChanged || branchChanged) {
    if (branchChanged) {
      deltaLines.push(
        `Git branch switched: ${session.lastBranchNotified || "(none)"} -> ${currentBranch || "(none)"}.`,
      );
    }
    const candidates: Array<{ label: string; entry: ParsedMemoryEntry }> = [];
    for (const e of readTrackEntries("user", dataDir).entries) {
      if (!injectedSet.has(e.id)) candidates.push({ label: "USER", entry: e });
    }
    for (const e of readTrackEntries("memory", dataDir).entries) {
      if (!injectedSet.has(e.id)) candidates.push({ label: "MEMORY", entry: e });
    }
    if (projectMeta) {
      const allKey = readTrackEntries("key", dataDir, { projectMeta }).entries;
      const visibleKey =
        settings.keyBranchFilter && currentBranch
          ? allKey.filter((e) => !e.branches || e.branches.includes(currentBranch))
          : allKey;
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

  if (
    settings.reviewEnabled &&
    session.turnsSinceReview >= settings.reviewInterval
  ) {
    deltaLines.push(
      `[Memory Review Due] ${session.turnsSinceReview} user turns completed since last review. Silently evaluate if any durable global preferences/facts (memory(action="propose", target="user"|"memory"|"key")) or reusable workflows (skill_manage(action="create")) emerged, then call memory(action="review_status", subAction="complete").`,
    );
  }

  const updatedSession: SessionState = {
    ...session,
    injectedEntryIds: Array.from(injectedSet),
    lastHookDeltaRevision: stateMeta.globalRevision,
    lastBranchNotified: currentBranch,
    updatedAt: Date.now(),
  };

  if (deltaLines.length === 0) {
    if (revChanged || branchChanged) {
      saveSessionState(dataDir, updatedSession);
    }
    return { deltaText: null, updatedSession };
  }

  saveSessionState(dataDir, updatedSession);
  return {
    deltaText: `[Memory Harness Delta]\n${deltaLines.join("\n")}`,
    updatedSession,
  };
}
