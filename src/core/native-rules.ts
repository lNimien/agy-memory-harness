import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteTextSync,
  canonicalizePath,
  getGeminiConfigDir,
  getHomeDir,
  readJsonSafeSync,
} from "./fs-lock";
import { detectGitRoot, resolveProjectIdentity } from "./git-utils";
import {
  addTrackEntry,
  readTrackEntries,
} from "./memory-store";
import type { ProjectMeta } from "./types";

export const RULE_FILE_CAP_BYTES = 24_000;
export const RULE_AGGREGATE_TOKEN_BUDGET = 20_000;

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

function readHostConfigDisabledPlugins(): Set<string> {
  const cfgPath = path.join(getGeminiConfigDir(), "config.json");
  const cfg = readJsonSafeSync<{ plugins?: Record<string, { enabled?: boolean }> } | null>(
    cfgPath,
    null,
  );
  const disabled = new Set<string>();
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

function slugifyRuleName(raw: string): string {
  const clean = raw
    .replace(/\.md$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return clean || `rule-${Date.now().toString(36)}`;
}

function buildRuleItem(opts: {
  filePath: string;
  relPath: string;
  scope: "project" | "global" | "plugin";
  kind: NativeRuleItem["kind"];
  editable: boolean;
  deletable: boolean;
  pluginName?: string;
}): NativeRuleItem | null {
  try {
    if (!fs.existsSync(opts.filePath)) return null;
    const st = fs.statSync(opts.filePath);
    if (!st.isFile()) return null;
    const content = fs.readFileSync(opts.filePath, "utf8");
    const sizeBytes = Buffer.byteLength(content, "utf8");
    const estimatedTokens = Math.max(1, Math.ceil(sizeBytes / 3.6));
    const lines = content
      .replace(/^---[\s\S]*?---\s*/, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith(">") && !l.startsWith("<!--"));
    const preview = (lines.slice(0, 3).join(" · ") || content.slice(0, 140)).slice(0, 160);
    return {
      id: Buffer.from(opts.filePath).toString("base64url").slice(0, 20),
      name: path.basename(opts.filePath),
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
      preview,
    };
  } catch {
    return null;
  }
}

/**
 * Inspects active Antigravity native rules across workspace hierarchy,
 * global personal ~/.gemini/config/rules, and enabled plugins.
 */
export function inspectNativeRules(workspacePath?: string | null): NativeRulesInspection {
  const seenPaths = new Set<string>();
  const projectRules: NativeRuleItem[] = [];
  const globalRules: NativeRuleItem[] = [];
  const pluginRules: NativeRuleItem[] = [];

  const pushUnique = (target: NativeRuleItem[], item: NativeRuleItem | null) => {
    if (!item) return;
    const key = canonicalizePath(item.filePath).toLowerCase();
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    target.push(item);
  };

  let resolvedWs: string | null = null;
  if (workspacePath && workspacePath.trim() && fs.existsSync(workspacePath)) {
    resolvedWs = canonicalizePath(workspacePath);
    const gitRoot = detectGitRoot(resolvedWs);
    const dirsToCheck: string[] = [];
    let cur = resolvedWs;
    for (let depth = 0; depth < 8; depth++) {
      dirsToCheck.push(cur);
      if (gitRoot && canonicalizePath(cur).toLowerCase() === gitRoot.toLowerCase()) break;
      const parent = path.dirname(cur);
      if (!parent || parent === cur) break;
      cur = parent;
    }

    for (const dir of dirsToCheck) {
      for (const docName of ["AGENTS.md", "GEMINI.md"]) {
        const p = path.join(dir, docName);
        pushUnique(
          projectRules,
          buildRuleItem({
            filePath: p,
            relPath: path.relative(resolvedWs, p) || docName,
            scope: "project",
            kind: "directory_doc",
            editable: true,
            deletable: false,
          }),
        );
      }
      for (const dotDir of [".agents", ".agent"]) {
        const rulesDir = path.join(dir, dotDir, "rules");
        if (fs.existsSync(rulesDir)) {
          try {
            const entries = fs.readdirSync(rulesDir, { withFileTypes: true }).sort((a, b) =>
              a.name.localeCompare(b.name),
            );
            for (const ent of entries) {
              if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".md")) continue;
              const p = path.join(rulesDir, ent.name);
              pushUnique(
                projectRules,
                buildRuleItem({
                  filePath: p,
                  relPath: path.relative(resolvedWs, p) || `${dotDir}/rules/${ent.name}`,
                  scope: "project",
                  kind: "rules_dir",
                  editable: true,
                  deletable: true,
                }),
              );
            }
          } catch {
            // Ignore unreadable directory
          }
        }
      }
    }
  }

  const home = getHomeDir();
  const geminiRoot = path.join(home, ".gemini");
  const geminiConfig = getGeminiConfigDir();

  for (const docName of ["AGENTS.md", "GEMINI.md"]) {
    const p1 = path.join(geminiRoot, docName);
    pushUnique(
      globalRules,
      buildRuleItem({
        filePath: p1,
        relPath: `~/.gemini/${docName}`,
        scope: "global",
        kind: "directory_doc",
        editable: true,
        deletable: false,
      }),
    );
    const p2 = path.join(geminiConfig, docName);
    pushUnique(
      globalRules,
      buildRuleItem({
        filePath: p2,
        relPath: `~/.gemini/config/${docName}`,
        scope: "global",
        kind: "directory_doc",
        editable: true,
        deletable: false,
      }),
    );
  }

  const globalRulesDir = path.join(geminiConfig, "rules");
  if (fs.existsSync(globalRulesDir)) {
    try {
      const entries = fs.readdirSync(globalRulesDir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
      for (const ent of entries) {
        if (!ent.isFile() || !ent.name.toLowerCase().endsWith(".md")) continue;
        const p = path.join(globalRulesDir, ent.name);
        pushUnique(
          globalRules,
          buildRuleItem({
            filePath: p,
            relPath: `~/.gemini/config/rules/${ent.name}`,
            scope: "global",
            kind: "rules_dir",
            editable: true,
            deletable: true,
          }),
        );
      }
    } catch {
      // Ignore
    }
  }

  // Enabled plugin rules
  const disabledPlugins = readHostConfigDisabledPlugins();
  const pluginsRoot = path.join(geminiConfig, "plugins");
  if (fs.existsSync(pluginsRoot)) {
    try {
      for (const pd of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory() && !pd.isSymbolicLink()) continue;
        if (disabledPlugins.has(pd.name)) continue;
        const rulePath = path.join(pluginsRoot, pd.name, "rules", "AGENTS.md");
        pushUnique(
          pluginRules,
          buildRuleItem({
            filePath: rulePath,
            relPath: `plugins/${pd.name}/rules/AGENTS.md`,
            scope: "plugin",
            kind: "plugin_rule",
            editable: false,
            deletable: false,
            pluginName: pd.name,
          }),
        );
      }
    } catch {
      // Ignore
    }
  }

  const all = [...projectRules, ...globalRules, ...pluginRules];
  const totalBytes = all.reduce((sum, r) => sum + r.sizeBytes, 0);
  const totalEstimatedTokens = all.reduce((sum, r) => sum + r.estimatedTokens, 0);
  const budgetPct = Math.min(100, Math.round((totalEstimatedTokens / RULE_AGGREGATE_TOKEN_BUDGET) * 1000) / 10);

  return {
    workspacePath: resolvedWs,
    projectRules,
    globalRules,
    pluginRules,
    totalBytes,
    totalEstimatedTokens,
    budgetLimitTokens: RULE_AGGREGATE_TOKEN_BUDGET,
    budgetPct,
    overBudget: totalEstimatedTokens > RULE_AGGREGATE_TOKEN_BUDGET,
  };
}

function canonicalizeWithAncestors(inputPath: string): string {
  let cur = path.resolve(inputPath);
  const tail: string[] = [];
  while (!fs.existsSync(cur)) {
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
  const base = fs.existsSync(cur) ? canonicalizePath(cur) : cur;
  return tail.length > 0 ? path.join(base, ...tail) : base;
}

function assertInsideRoot(rootDir: string, candidate: string): string {
  const r = canonicalizeWithAncestors(rootDir);
  const t = canonicalizeWithAncestors(candidate);
  const rel =
    process.platform === "win32"
      ? path.relative(r.toLowerCase(), t.toLowerCase())
      : path.relative(r, t);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Security block: path outside allowed scope (${candidate})`);
  }
  return t;
}

export function saveNativeRule(input: {
  scope: "project" | "global";
  fileName?: string;
  targetPath?: string;
  content: string;
  workspacePath?: string | null;
}): { ok: boolean; filePath?: string; message: string } {
  const body = (input.content || "").trimEnd();
  if (!body.trim()) {
    return { ok: false, message: "Rule content cannot be empty" };
  }
  const geminiConfig = getGeminiConfigDir();
  const home = getHomeDir();

  if (input.targetPath && fs.existsSync(input.targetPath)) {
    const resolved = path.resolve(input.targetPath);
    const allowedRoots: string[] = [];
    if (input.scope === "project") {
      if (!input.workspacePath?.trim()) {
        return { ok: false, message: "Bind a workspace directory before editing project rules" };
      }
      const ws = canonicalizePath(input.workspacePath);
      const gitRoot = detectGitRoot(ws);
      allowedRoots.push(gitRoot || ws);
    } else {
      allowedRoots.push(path.join(home, ".gemini"));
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
    return { ok: true, filePath: resolved, message: `Saved rule ${path.basename(resolved)}` };
  }

  const slug = slugifyRuleName(input.fileName || "custom-rule");
  let baseDir: string;
  if (input.scope === "project") {
    if (!input.workspacePath?.trim()) {
      return { ok: false, message: "Creating a project rule requires an active workspace path" };
    }
    baseDir = path.join(canonicalizePath(input.workspacePath), ".agents", "rules");
  } else {
    baseDir = path.join(geminiConfig, "rules");
  }
  const dest = assertInsideRoot(baseDir, path.join(baseDir, `${slug}.md`));
  fs.mkdirSync(baseDir, { recursive: true });
  atomicWriteTextSync(dest, body + "\n");
  return {
    ok: true,
    filePath: dest,
    message: `Saved to ${input.scope === "project" ? "project" : "global"} native rules (${path.basename(dest)})`,
  };
}

export function deleteNativeRule(input: {
  scope: "project" | "global";
  filePath: string;
  workspacePath?: string | null;
}): { ok: boolean; message: string } {
  const target = path.resolve(input.filePath);
  if (!fs.existsSync(target)) {
    return { ok: false, message: "Target rule file not found" };
  }
  const allowedDir =
    input.scope === "project"
      ? input.workspacePath?.trim()
        ? path.join(canonicalizePath(input.workspacePath), ".agents", "rules")
        : null
      : path.join(getGeminiConfigDir(), "rules");
  if (!allowedDir) {
    return { ok: false, message: "Workspace path missing; cannot verify rule ownership" };
  }
  let resolvedTarget: string;
  try {
    resolvedTarget = assertInsideRoot(allowedDir, target);
  } catch {
    return {
      ok: false,
      message: "Only standalone rule files under .agents/rules/*.md or ~/.gemini/config/rules/*.md can be deleted; root AGENTS.md is protected.",
    };
  }
  fs.rmSync(resolvedTarget, { force: true });
  return { ok: true, message: `Deleted rule ${path.basename(target)}` };
}

export function migrateNativeRuleScope(input: {
  filePath: string;
  fromScope: "project" | "global";
  toScope: "project" | "global";
  workspacePath?: string | null;
  move?: boolean;
}): { ok: boolean; destPath?: string; message: string } {
  if (input.fromScope === input.toScope) {
    return { ok: false, message: "Source and target scopes are identical" };
  }
  if (!fs.existsSync(input.filePath)) {
    return { ok: false, message: `Source file not found: ${input.filePath}` };
  }
  const content = fs.readFileSync(input.filePath, "utf8");
  const baseName = path.basename(input.filePath, ".md");
  const fileName =
    baseName.toUpperCase() === "AGENTS" || baseName.toUpperCase() === "GEMINI"
      ? `${input.fromScope}-rules`
      : baseName;

  const saved = saveNativeRule({
    scope: input.toScope,
    fileName,
    content,
    workspacePath: input.workspacePath,
  });
  if (!saved.ok) return saved;

  let removedSrc = false;
  if (input.move) {
    const del = deleteNativeRule({
      scope: input.fromScope,
      filePath: input.filePath,
      workspacePath: input.workspacePath,
    });
    removedSrc = del.ok;
  }

  return {
    ok: true,
    destPath: saved.filePath,
    message: `${removedSrc ? "Moved" : "Copied"} native rule to ${input.toScope === "project" ? "project (.agents/rules)" : "global (~/.gemini/config/rules)"}`,
  };
}

/**
 * Exports a clean-storage § memory entry from KEY.md / MEMORY.md / USER.md into a native Antigravity rule file.
 */
export function exportMemoryEntryToNativeRule(
  dataDir: string,
  input: {
    track: "key" | "memory" | "user";
    entryId: string;
    targetScope: "project" | "global";
    ruleSlug?: string;
    workspacePath?: string | null;
    projectMeta?: ProjectMeta | null;
  },
): { ok: boolean; filePath?: string; message: string } {
  const projectMeta =
    input.projectMeta ||
    (input.workspacePath ? resolveProjectIdentity(input.workspacePath, dataDir) : null);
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
    entry.body.trim(),
  ]
    .filter((l, idx, arr) => l !== "" || (idx > 0 && arr[idx - 1] !== ""))
    .join("\n");

  return saveNativeRule({
    scope: input.targetScope,
    fileName: slug,
    content: md,
    workspacePath: input.workspacePath,
  });
}

/**
 * Imports a native .agents/rules/*.md file into clean central storage (KEY.md or MEMORY.md)
 * so developers can keep repo workspaces free of uncommitted .agents/ clutter when needed.
 */
export function importNativeRuleToCleanMemory(
  dataDir: string,
  input: {
    filePath: string;
    targetTrack: "key" | "memory";
    workspacePath?: string | null;
    removeRuleFile?: boolean;
  },
): { ok: boolean; entryId?: string; message: string } {
  if (!fs.existsSync(input.filePath)) {
    return { ok: false, message: `Rule file not found: ${input.filePath}` };
  }
  const raw = fs.readFileSync(input.filePath, "utf8").trim();
  if (!raw) return { ok: false, message: "Rule file content is empty" };

  const firstHeading = /^#\s+(.+)$/m.exec(raw)?.[1]?.trim() || path.basename(input.filePath, ".md");
  const added = addTrackEntry(input.targetTrack, dataDir, {
    content: raw,
    summary: firstHeading.slice(0, 120),
    workspacePath: input.targetTrack === "key" ? input.workspacePath : null,
  });

  let removed = false;
  if (input.removeRuleFile) {
    const scope = input.filePath.includes(".agents") ? "project" : "global";
    removed = deleteNativeRule({
      scope,
      filePath: input.filePath,
      workspacePath: input.workspacePath,
    }).ok;
  }

  return {
    ok: true,
    entryId: added.entry.id,
    message: `Imported native rule into clean memory (${input.targetTrack.toUpperCase()} [${added.entry.id}])${removed ? " and removed original rule file" : ""}`,
  };
}


