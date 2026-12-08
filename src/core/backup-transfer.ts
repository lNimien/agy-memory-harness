import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteJsonSync,
  expandTilde,
  loadSettings,
  todayDateStr,
} from "./fs-lock";
import {
  listRegisteredProjects,
  resolveProjectIdentity,
} from "./git-utils";
import {
  addTrackEntry,
  parseMemoryText,
  proposeSuggestion,
  readTrackEntries,
} from "./memory-store";
import {
  addTodoItem,
  listAllTodosForUI,
  readTodoFile,
} from "./todo-store";
import type {
  HarnessSettings,
  ParsedMemoryEntry,
  ProjectMeta,
  TodoTrack,
} from "./types";

export interface MemoryBundle {
  schemaVersion: 1;
  plugin: "antigravity-memory-harness";
  exportedAt: string;
  settings?: Partial<HarnessSettings>;
  global: {
    user: ParsedMemoryEntry[];
    memory: ParsedMemoryEntry[];
    userArchive: ParsedMemoryEntry[];
    memoryArchive: ParsedMemoryEntry[];
  };
  projects: Array<{
    name: string;
    path: string;
    storageMode: string;
    key: ParsedMemoryEntry[];
    keyArchive: ParsedMemoryEntry[];
    projectLog: ParsedMemoryEntry[];
  }>;
  todos: {
    project: Array<{ text: string; quadrant: string | null; due: string | null; status: string; cat: string | null }>;
    work: Array<{ text: string; quadrant: string | null; due: string | null; status: string; cat: string | null }>;
    life: Array<{ text: string; quadrant: string | null; due: string | null; status: string; cat: string | null }>;
    daily: Array<{ text: string; quadrant: string | null; due: string | null; status: string; cat: string | null }>;
  };
}

export interface ExportReport {
  ok: boolean;
  outputPath: string;
  counts: {
    user: number;
    memory: number;
    projects: number;
    todos: number;
  };
  message: string;
}

export interface ImportReport {
  ok: boolean;
  sourcePath: string;
  imported: {
    user: number;
    memory: number;
    key: number;
    projectLog: number;
    todos: number;
    suggestions: number;
  };
  skippedDuplicate: number;
  message: string;
}

/**
 * Exports global tracks, project tracks, todos, custom prompts, and scratchpad
 * into a single portable JSON bundle for machine migration or backup.
 */
export function exportMemoryBundle(
  dataDir: string,
  opts?: { outputPath?: string | null; activeProject?: ProjectMeta | null },
): ExportReport {
  const defaultPath = path.join(
    dataDir,
    "backups",
    `memory-harness-backup-${todayDateStr()}.json`,
  );
  const outputPath = opts?.outputPath?.trim()
    ? path.resolve(expandTilde(opts.outputPath.trim()))
    : defaultPath;

  const settings = loadSettings(dataDir);
  const userEntries = readTrackEntries("user", dataDir).entries;
  const memEntries = readTrackEntries("memory", dataDir).entries;
  const userArchive = readTrackEntries("user-archive", dataDir).entries;
  const memArchive = readTrackEntries("memory-archive", dataDir).entries;

  const registered = listRegisteredProjects(dataDir);
  if (opts?.activeProject && !registered.some((p) => p.id === opts.activeProject!.id)) {
    registered.unshift(opts.activeProject);
  }

  const projectsOut = registered.map((proj) => ({
    name: proj.name,
    path: proj.path,
    storageMode: proj.storageMode,
    key: readTrackEntries("key", dataDir, { projectMeta: proj }).entries,
    keyArchive: readTrackEntries("key-archive", dataDir, { projectMeta: proj }).entries,
    projectLog: readTrackEntries("project", dataDir, { projectMeta: proj }).entries.slice(-120),
  }));

  const todosData = listAllTodosForUI(dataDir, {
    projectMeta: opts?.activeProject || registered[0] || null,
  });
  const mapTodo = (items: typeof todosData.work) =>
    items.map((t) => ({
      text: t.text,
      quadrant: t.quadrant,
      due: t.due,
      status: t.status,
      cat: t.cat,
    }));

  const bundle: MemoryBundle = {
    schemaVersion: 1,
    plugin: "antigravity-memory-harness",
    exportedAt: new Date().toISOString(),
    settings: {
      autoJournalEnabled: settings.autoJournalEnabled,
      reviewEnabled: settings.reviewEnabled,
      reviewInterval: settings.reviewInterval,
      keyBranchFilter: settings.keyBranchFilter,
      injectRecentProjectLog: settings.injectRecentProjectLog,
      uiLang: settings.uiLang,
      uiTheme: settings.uiTheme,
    },
    global: {
      user: userEntries,
      memory: memEntries,
      userArchive,
      memoryArchive: memArchive,
    },
    projects: projectsOut,
    todos: {
      project: mapTodo(todosData.project),
      work: mapTodo(todosData.work),
      life: mapTodo(todosData.life),
      daily: mapTodo(todosData.daily),
    },
  };

  atomicWriteJsonSync(outputPath, bundle);
  const totalTodos =
    bundle.todos.project.length +
    bundle.todos.work.length +
    bundle.todos.life.length +
    bundle.todos.daily.length;

  return {
    ok: true,
    outputPath,
    counts: {
      user: userEntries.length,
      memory: memEntries.length,
      projects: projectsOut.length,
      todos: totalTodos,
    },
    message: `Backup exported to ${outputPath} (global: ${memEntries.length + userEntries.length}, projects: ${projectsOut.length}, todos: ${totalTodos})`,
  };
}

function importEntriesIntoTrack(
  filePath: string,
  track: "user" | "memory" | "key" | "project" | "user-archive" | "memory-archive" | "key-archive",
  dataDir: string,
  opts: {
    projectMeta?: ProjectMeta | null;
    report: ImportReport;
    counterKey: keyof ImportReport["imported"];
  },
): void {
  if (!fs.existsSync(filePath)) return;
  const raw = fs.readFileSync(filePath, "utf8");
  const parsed = parseMemoryText(raw);
  for (const entry of parsed) {
    const res = addTrackEntry(track, dataDir, {
      content: entry.body,
      summary: entry.summary,
      branches: entry.branches,
      projectMeta: opts.projectMeta || null,
      preserveDate: entry.date || undefined,
      skipDedup: track === "project" || track.endsWith("-archive"),
    });
    if (res.deduplicated) {
      opts.report.skippedDuplicate++;
    } else if (typeof opts.report.imported[opts.counterKey] === "number") {
      (opts.report.imported[opts.counterKey] as number)++;
    }
  }
}

function importJsonBundle(bundle: MemoryBundle, dataDir: string, activeWs: string | null, report: ImportReport): void {
  const pushGlobal = (
    items: ParsedMemoryEntry[] | undefined,
    track: "user" | "memory" | "user-archive" | "memory-archive",
    counterKey?: "user" | "memory",
  ) => {
    for (const e of items || []) {
      const res = addTrackEntry(track, dataDir, {
        content: e.body,
        summary: e.summary,
        branches: e.branches,
        preserveDate: e.date || undefined,
        skipDedup: track.endsWith("-archive"),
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
    const targetPath =
      proj.path && fs.existsSync(proj.path)
        ? proj.path
        : activeWs || path.join(dataDir, "imported-projects", proj.name || "project");
    const meta = resolveProjectIdentity(targetPath, dataDir);
    for (const e of proj.key || []) {
      const res = addTrackEntry("key", dataDir, {
        content: e.body,
        summary: e.summary,
        branches: e.branches,
        projectMeta: meta,
        preserveDate: e.date || undefined,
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
        preserveDate: e.date || undefined,
        skipDedup: true,
      });
    }
    for (const e of proj.projectLog || []) {
      addTrackEntry("project", dataDir, {
        content: e.body,
        summary: e.summary,
        projectMeta: meta,
        preserveDate: e.date || undefined,
        skipDedup: true,
      });
      report.imported.projectLog++;
    }
  }

  for (const tr of ["project", "work", "life", "daily"] as TodoTrack[]) {
    const list = bundle.todos?.[tr] || [];
    const activeMeta =
      tr === "project" && activeWs ? resolveProjectIdentity(activeWs, dataDir) : null;
    for (const item of list) {
      if (!item.text?.trim()) continue;
      addTodoItem(tr, dataDir, {
        text: item.text,
        quadrant: (item.quadrant as "q1" | "q2" | "q3" | "q4" | null) || null,
        due: item.due || null,
        cat: item.cat || null,
        status: (item.status as "pending" | "doing" | "done" | "blocked" | "cancelled") || "pending",
        workspacePath: activeWs,
        projectMeta: activeMeta,
      });
      report.imported.todos++;
    }
  }
}

function importMarkdownDir(
  sourceDir: string,
  dataDir: string,
  activeWs: string | null,
  report: ImportReport,
): void {
  importEntriesIntoTrack(path.join(sourceDir, "USER.md"), "user", dataDir, {
    report,
    counterKey: "user",
  });
  importEntriesIntoTrack(path.join(sourceDir, "MEMORY.md"), "memory", dataDir, {
    report,
    counterKey: "memory",
  });
  importEntriesIntoTrack(path.join(sourceDir, "global", "USER.md"), "user", dataDir, {
    report,
    counterKey: "user",
  });
  importEntriesIntoTrack(path.join(sourceDir, "global", "MEMORY.md"), "memory", dataDir, {
    report,
    counterKey: "memory",
  });
  if (activeWs) {
    const activeMeta = resolveProjectIdentity(activeWs, dataDir);
    importEntriesIntoTrack(path.join(sourceDir, "KEY.md"), "key", dataDir, {
      projectMeta: activeMeta,
      report,
      counterKey: "key",
    });
  }

  const srcTodo = path.join(sourceDir, "TODO.md");
  if (fs.existsSync(srcTodo)) {
    for (const item of readTodoFile(srcTodo)) {
      addTodoItem("work", dataDir, {
        text: item.text,
        quadrant: item.quadrant,
        due: item.due,
        cat: item.cat,
        status: item.status,
      });
      report.imported.todos++;
    }
  }

  const projectsDir = path.join(sourceDir, "projects");
  if (fs.existsSync(projectsDir)) {
    for (const ent of fs.readdirSync(projectsDir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const pDir = path.join(projectsDir, ent.name);
      const targetWs = activeWs || path.join(dataDir, "imported-projects", ent.name);
      const pMeta = resolveProjectIdentity(targetWs, dataDir);
      importEntriesIntoTrack(path.join(pDir, "KEY.md"), "key", dataDir, {
        projectMeta: pMeta,
        report,
        counterKey: "key",
      });
      importEntriesIntoTrack(path.join(pDir, "PROJECT_LOG.md"), "project", dataDir, {
        projectMeta: pMeta,
        report,
        counterKey: "projectLog",
      });
    }
  }

  const sugFile = path.join(sourceDir, "SUGGESTIONS.jsonl");
  if (fs.existsSync(sugFile)) {
    for (const line of fs.readFileSync(sugFile, "utf8").split(/\r?\n/).filter(Boolean)) {
      try {
        const obj = JSON.parse(line) as { target?: string; content?: string; summary?: string };
        if (!obj.content) continue;
        const target =
          obj.target === "user" || obj.target === "memory" || obj.target === "key"
            ? obj.target
            : "memory";
        proposeSuggestion(dataDir, {
          kind: "memory",
          target,
          content: obj.content,
          summary: obj.summary,
          workspacePath: activeWs,
          reason: "Imported from external suggestions file",
        });
        report.imported.suggestions++;
      } catch {
        // Ignore malformed line
      }
    }
  }
}

/**
 * Imports memories from either an exported JSON bundle or a directory containing
 * §-delimited Markdown tracks (`USER.md`, `MEMORY.md`, `KEY.md`, `TODO.md`, etc.).
 */
export function importMemoryBundle(input: {
  dataDir: string;
  sourcePath: string;
  activeWorkspacePath?: string | null;
}): ImportReport {
  const resolved = path.resolve(expandTilde(input.sourcePath.trim()));
  const report: ImportReport = {
    ok: false,
    sourcePath: resolved,
    imported: {
      user: 0,
      memory: 0,
      key: 0,
      projectLog: 0,
      todos: 0,
      suggestions: 0,
    },
    skippedDuplicate: 0,
    message: "",
  };

  if (!input.sourcePath.trim() || !fs.existsSync(resolved)) {
    report.message = `Backup file or directory not found: ${resolved}`;
    return report;
  }

  const st = fs.statSync(resolved);
  if (st.isFile()) {
    try {
      const raw = JSON.parse(fs.readFileSync(resolved, "utf8")) as MemoryBundle;
      if (!raw || raw.schemaVersion !== 1 || !raw.global) {
        report.message = "Invalid JSON memory backup format (requires schemaVersion: 1)";
        return report;
      }
      importJsonBundle(raw, input.dataDir, input.activeWorkspacePath || null, report);
      report.ok = true;
    } catch (err: unknown) {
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
  report.message =
    `Import complete: USER +${c.user} · MEMORY +${c.memory} · KEY +${c.key} · ` +
    `Todos +${c.todos} · Suggestions +${c.suggestions}` +
    (report.skippedDuplicate > 0 ? ` (${report.skippedDuplicate} duplicates skipped)` : "");
  return report;
}
