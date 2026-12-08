import fs from "node:fs";
import path from "node:path";
import {
  atomicWriteJsonSync,
  atomicWriteTextSync,
  getGeminiConfigDir,
  getHomeDir,
  readJsonSafeSync,
} from "./fs-lock";
import type { SkillRecord, SkillScope } from "./types";

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const MAX_SKILL_TEXT_BYTES = 512 * 1024;

export function isValidSkillName(name: string): boolean {
  return SKILL_NAME_RE.test(name);
}

function unquote(val: string): string {
  if (
    val.length >= 2 &&
    ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
  ) {
    return val.slice(1, -1);
  }
  return val;
}

export function parseSkillFrontmatter(
  text: string,
): { name: string; description: string; body: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return null;
  const fields: Record<string, string> = {};
  const lines = m[1]!.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const cleanLine = lines[i]!.replace(/\r+$/, "");
    const field = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(cleanLine);
    if (!field) continue;
    const key = field[1]!;
    let rawVal = field[2]!.trim();
    // Support YAML folded scalar >- or |
    if (rawVal === ">-" || rawVal === ">" || rawVal === "|" || rawVal === "|-") {
      const folded: string[] = [];
      while (i + 1 < lines.length) {
        const nextLine = lines[i + 1]!.replace(/\r+$/, "");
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
    const quoted =
      (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'"));
    fields[key] = quoted ? unquote(rawVal) : rawVal;
  }
  if (!fields.name || !fields.description) return null;
  return { name: fields.name, description: fields.description, body: m[2] || "" };
}

function copyDirCrossDeviceSafe(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(src, dest);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EXDEV" || code === "EPERM" || code === "EEXIST") {
      fs.cpSync(src, dest, { recursive: true, force: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

export function getSkillRoots(
  dataDir: string,
  workspacePath?: string | null,
): {
  pendingDir: string;
  projectActiveDir: string | null;
  projectDisabledDir: string | null;
  globalActiveDir: string;
  globalDisabledDir: string;
  pluginsRoot: string;
  builtinPluginsRoot: string;
  builtinSkillsRoot: string;
} {
  const geminiConfig = getGeminiConfigDir();
  const home = getHomeDir();
  return {
    pendingDir: path.join(dataDir, "pending-skills"),
    projectActiveDir: workspacePath ? path.join(workspacePath, ".agents", "skills") : null,
    projectDisabledDir: workspacePath
      ? path.join(workspacePath, ".agents", ".skills-disabled")
      : null,
    globalActiveDir: path.join(geminiConfig, "skills"),
    globalDisabledDir: path.join(geminiConfig, ".skills-disabled"),
    pluginsRoot: path.join(geminiConfig, "plugins"),
    builtinPluginsRoot: path.join(home, ".gemini", "antigravity", "builtin", "plugins"),
    builtinSkillsRoot: path.join(home, ".gemini", "antigravity", "builtin", "skills"),
  };
}

function scanSkillDir(
  dir: string | null,
  scope: SkillScope,
  enabled: boolean,
  editable: boolean,
  migratable: boolean,
  pluginName?: string,
): SkillRecord[] {
  if (!dir || !fs.existsSync(dir)) return [];
  const out: SkillRecord[] = [];
  let entries: fs.Dirent[] = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  for (const ent of entries) {
    if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
    const skillDir = path.join(dir, ent.name);
    const skillFile = path.join(skillDir, "SKILL.md");
    if (!fs.existsSync(skillFile)) continue;
    try {
      const content = fs.readFileSync(skillFile, "utf8");
      const parsed = parseSkillFrontmatter(content);
      const name = parsed?.name || ent.name;
      const meta =
        scope === "pending"
          ? readJsonSafeSync<{
              targetScope?: "project" | "global";
              projectPath?: string;
              reason?: string;
              createdAt?: string;
            }>(path.join(skillDir, ".harness-meta.json"), {})
          : {};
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
        createdAt: meta.createdAt,
      });
    } catch {
      // Skip unreadable SKILL.md
    }
  }
  return out;
}

export function listAllSkills(
  dataDir: string,
  workspacePath?: string | null,
): SkillRecord[] {
  const roots = getSkillRoots(dataDir, workspacePath);
  const all: SkillRecord[] = [];

  all.push(...scanSkillDir(roots.pendingDir, "pending", false, true, false));
  all.push(...scanSkillDir(roots.projectActiveDir, "project", true, true, true));
  all.push(...scanSkillDir(roots.projectDisabledDir, "project", false, true, true));
  all.push(...scanSkillDir(roots.globalActiveDir, "global", true, true, true));
  all.push(...scanSkillDir(roots.globalDisabledDir, "global", false, true, true));

  const cfg = readJsonSafeSync<{ plugins?: Record<string, { enabled?: boolean }> } | null>(
    path.join(getGeminiConfigDir(), "config.json"),
    null,
  );
  const disabledPlugins = new Set<string>();
  if (cfg?.plugins && typeof cfg.plugins === "object") {
    for (const [k, v] of Object.entries(cfg.plugins)) {
      if (v && v.enabled === false) disabledPlugins.add(k);
    }
  }

  if (fs.existsSync(roots.pluginsRoot)) {
    try {
      for (const pd of fs.readdirSync(roots.pluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory() && !pd.isSymbolicLink()) continue;
        if (disabledPlugins.has(pd.name)) continue;
        all.push(
          ...scanSkillDir(
            path.join(roots.pluginsRoot, pd.name, "skills"),
            "plugin",
            true,
            false,
            false,
            pd.name,
          ),
        );
      }
    } catch {
      // Ignore
    }
  }

  all.push(...scanSkillDir(roots.builtinSkillsRoot, "builtin", true, false, false, "builtin"));
  if (fs.existsSync(roots.builtinPluginsRoot)) {
    try {
      for (const pd of fs.readdirSync(roots.builtinPluginsRoot, { withFileTypes: true })) {
        if (!pd.isDirectory()) continue;
        all.push(
          ...scanSkillDir(
            path.join(roots.builtinPluginsRoot, pd.name, "skills"),
            "builtin",
            true,
            false,
            false,
            pd.name,
          ),
        );
      }
    } catch {
      // Ignore
    }
  }

  return all;
}

export function createPendingSkill(
  dataDir: string,
  input: {
    name: string;
    content: string;
    targetScope?: "project" | "global";
    workspacePath?: string | null;
    reason?: string;
  },
): { ok: boolean; skillDir?: string; message: string } {
  const name = input.name.trim();
  if (!isValidSkillName(name)) {
    return { ok: false, message: `Invalid skill name '${name}': must be lowercase kebab-case` };
  }
  const parsed = parseSkillFrontmatter(input.content);
  if (!parsed || parsed.name !== name) {
    return {
      ok: false,
      message: `SKILL.md must include YAML frontmatter with matching name: ${name} and non-empty description`,
    };
  }
  const targetScope = input.targetScope || (input.workspacePath ? "project" : "global");
  const skillDir = path.join(dataDir, "pending-skills", name);
  fs.mkdirSync(skillDir, { recursive: true });
  atomicWriteTextSync(path.join(skillDir, "SKILL.md"), input.content.trimEnd() + "\n");
  atomicWriteJsonSync(path.join(skillDir, ".harness-meta.json"), {
    targetScope,
    projectPath: input.workspacePath || undefined,
    reason: input.reason || undefined,
    createdAt: new Date().toISOString(),
  });
  return {
    ok: true,
    skillDir,
    message: `Skill '${name}' queued for approval (target: ${targetScope})`,
  };
}

export function approvePendingSkill(
  dataDir: string,
  name: string,
  overrideScope?: "project" | "global",
  workspacePath?: string | null,
): { ok: boolean; targetDir?: string; message: string } {
  if (!isValidSkillName(name)) {
    return { ok: false, message: `Invalid skill name: ${name}` };
  }
  const pendingDir = path.join(dataDir, "pending-skills", name);
  if (!fs.existsSync(path.join(pendingDir, "SKILL.md"))) {
    return { ok: false, message: `Pending skill not found: ${name}` };
  }
  const meta = readJsonSafeSync<{ targetScope?: "project" | "global"; projectPath?: string }>(
    path.join(pendingDir, ".harness-meta.json"),
    {},
  );
  const scope = overrideScope || meta.targetScope || "global";
  const effectiveWs = workspacePath || meta.projectPath;
  const roots = getSkillRoots(dataDir, effectiveWs);
  const baseDest = scope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!baseDest) {
    return { ok: false, message: "Cannot approve as project skill without a workspace path" };
  }
  const destDir = path.join(baseDest, name);
  if (fs.existsSync(path.join(destDir, "SKILL.md"))) {
    return { ok: false, message: `Skill '${name}' already exists in ${scope} scope` };
  }

  try {
    fs.rmSync(path.join(pendingDir, ".harness-meta.json"), { force: true });
  } catch {
    // Ignore
  }
  copyDirCrossDeviceSafe(pendingDir, destDir);
  return { ok: true, targetDir: destDir, message: `Approved '${name}' into ${scope} skills` };
}

export function rejectPendingSkill(dataDir: string, name: string): { ok: boolean; message: string } {
  if (!isValidSkillName(name)) return { ok: false, message: "Invalid skill name" };
  const pendingDir = path.join(dataDir, "pending-skills", name);
  if (!fs.existsSync(pendingDir)) return { ok: false, message: `Pending skill not found: ${name}` };
  fs.rmSync(pendingDir, { recursive: true, force: true });
  return { ok: true, message: `Rejected and removed pending skill '${name}'` };
}

export function toggleSkillEnabled(
  dataDir: string,
  name: string,
  scope: "project" | "global",
  enable: boolean,
  workspacePath?: string | null,
): { ok: boolean; message: string } {
  if (!isValidSkillName(name)) return { ok: false, message: "Invalid skill name" };
  const roots = getSkillRoots(dataDir, workspacePath);
  const activeRoot = scope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  const disabledRoot = scope === "project" ? roots.projectDisabledDir : roots.globalDisabledDir;
  if (!activeRoot || !disabledRoot) {
    return { ok: false, message: "Missing workspace path for project skill toggle" };
  }
  const from = path.join(enable ? disabledRoot : activeRoot, name);
  const to = path.join(enable ? activeRoot : disabledRoot, name);
  if (!fs.existsSync(from)) {
    if (fs.existsSync(to)) {
      return { ok: true, message: `Skill '${name}' is already ${enable ? "enabled" : "disabled"}` };
    }
    return { ok: false, message: `Skill '${name}' not found in ${scope} scope` };
  }
  copyDirCrossDeviceSafe(from, to);
  return { ok: true, message: `${enable ? "Enabled" : "Disabled"} ${scope} skill '${name}'` };
}

export function migrateSkillScope(
  dataDir: string,
  name: string,
  fromScope: "project" | "global",
  toScope: "project" | "global",
  workspacePath?: string | null,
  move = false,
): { ok: boolean; destDir?: string; message: string } {
  if (!isValidSkillName(name)) return { ok: false, message: "Invalid skill name" };
  if (fromScope === toScope) return { ok: false, message: "Source and target scopes are identical" };
  const roots = getSkillRoots(dataDir, workspacePath);
  const srcActive = fromScope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  const srcDisabled = fromScope === "project" ? roots.projectDisabledDir : roots.globalDisabledDir;
  const dstActive = toScope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!srcActive || !dstActive) {
    return { ok: false, message: "Project scope operation requires an active workspace path" };
  }
  const srcDir = fs.existsSync(path.join(srcActive, name))
    ? path.join(srcActive, name)
    : srcDisabled && fs.existsSync(path.join(srcDisabled, name))
      ? path.join(srcDisabled, name)
      : null;
  if (!srcDir) {
    return { ok: false, message: `Skill '${name}' not found in ${fromScope} scope` };
  }
  const dstDir = path.join(dstActive, name);
  if (fs.existsSync(dstDir)) {
    return { ok: false, message: `Skill '${name}' already exists in ${toScope} scope` };
  }
  if (move) {
    copyDirCrossDeviceSafe(srcDir, dstDir);
  } else {
    fs.mkdirSync(dstActive, { recursive: true });
    fs.cpSync(srcDir, dstDir, { recursive: true });
  }
  return {
    ok: true,
    destDir: dstDir,
    message: `${move ? "Moved" : "Copied"} '${name}' from ${fromScope} to ${toScope}`,
  };
}

/**
 * Directly creates a new Antigravity skill in `.agents/skills/<name>` (project)
 * or `~/.gemini/config/skills/<name>` (global) from the visual workbench.
 */
export function createDirectSkill(
  dataDir: string,
  input: {
    name: string;
    description: string;
    body?: string;
    scope: "project" | "global";
    workspacePath?: string | null;
    extraFiles?: Array<{ relPath: string; content: string }>;
  },
): { ok: boolean; skillDir?: string; skillFile?: string; message: string } {
  const name = input.name.trim();
  if (!isValidSkillName(name)) {
    return {
      ok: false,
      message: `Invalid skill folder name '${name}': use lowercase letters, digits, and hyphens (kebab-case), e.g. release-check`,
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
  const skillDir = path.join(baseDir, name);
  const disabledDir =
    input.scope === "project" && roots.projectDisabledDir
      ? path.join(roots.projectDisabledDir, name)
      : input.scope === "global"
        ? path.join(roots.globalDisabledDir, name)
        : "";
  if (fs.existsSync(path.join(skillDir, "SKILL.md")) || (disabledDir && fs.existsSync(disabledDir))) {
    return {
      ok: false,
      message: `A skill named '${name}' already exists in target scope`,
    };
  }

  const cleanBody =
    input.body?.trim() ||
    `# ${name}\n\n## When to Use\n- ${desc}\n\n## Steps\n1. Check prerequisites and target files first\n2. Run the standard workflow and verify results\n`;
  const skillMd = [
    "---",
    `name: ${name}`,
    "description: >-",
    `  ${desc}`,
    "---",
    "",
    cleanBody,
    "",
  ].join("\n");

  fs.mkdirSync(skillDir, { recursive: true });
  const skillFile = path.join(skillDir, "SKILL.md");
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
    message: `Created ${input.scope === "project" ? "project (.agents/skills)" : "global (~/.gemini/config/skills)"} skill '${name}'`,
  };
}

/**
 * Safely deletes a user-authored project or global skill (blocks builtin & plugin scopes).
 */
export function deleteUserSkill(
  dataDir: string,
  input: {
    name: string;
    scope: "project" | "global";
    workspacePath?: string | null;
  },
): { ok: boolean; message: string } {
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

  const candidates = [path.join(activeRoot, name)];
  if (disabledRoot) candidates.push(path.join(disabledRoot, name));

  let deleted = false;
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      deleted = true;
    }
  }
  if (!deleted) {
    return { ok: false, message: `Skill '${name}' not found` };
  }
  return {
    ok: true,
    message: `Deleted ${input.scope === "project" ? "project" : "global"} skill '${name}'`,
  };
}

/**
 * Forks a plugin, builtin, project, or global skill into either project `.agents/skills/`
 * or global `~/.gemini/config/skills/` for customization without altering the source.
 */
export function forkSkillToScope(
  dataDir: string,
  input: {
    name: string;
    newName?: string;
    sourceDirPath: string;
    targetScope: "project" | "global";
    workspacePath?: string | null;
  },
): { ok: boolean; destDir?: string; message: string } {
  const finalName = (input.newName || input.name).trim();
  if (!isValidSkillName(finalName)) return { ok: false, message: `Invalid skill name: ${finalName}` };
  if (!input.sourceDirPath || !fs.existsSync(path.join(input.sourceDirPath, "SKILL.md"))) {
    return { ok: false, message: `Source skill directory not found: ${input.sourceDirPath}` };
  }
  const roots = getSkillRoots(dataDir, input.workspacePath);
  const baseDir = input.targetScope === "project" ? roots.projectActiveDir : roots.globalActiveDir;
  if (!baseDir) {
    return { ok: false, message: "Bind an active project workspace path to fork as a project skill." };
  }
  const destDir = path.join(baseDir, finalName);
  if (fs.existsSync(destDir)) {
    return {
      ok: false,
      message: `A skill named '${finalName}' already exists in target scope`,
    };
  }
  fs.mkdirSync(baseDir, { recursive: true });
  fs.cpSync(input.sourceDirPath, destDir, { recursive: true });
  return {
    ok: true,
    destDir,
    message: `Forked '${finalName}' to ${input.targetScope === "project" ? "project (.agents/skills)" : "global (~/.gemini/config/skills)"}`,
  };
}

export function forkSkillToProject(
  dataDir: string,
  name: string,
  sourceDirPath: string,
  workspacePath?: string | null,
): { ok: boolean; destDir?: string; message: string } {
  return forkSkillToScope(dataDir, {
    name,
    sourceDirPath,
    targetScope: "project",
    workspacePath,
  });
}

export function manageSkillSubfile(
  skillDir: string,
  relPath: string,
  action: "write" | "delete",
  content = "",
): { ok: boolean; relPath: string; message: string } {
  const cleanRel = relPath.trim().replace(/^[/\\]+/, "").replace(/\\/g, "/");
  if (!cleanRel) {
    return { ok: false, relPath: cleanRel, message: "Filename cannot be empty" };
  }
  const target = assertInsideSkillDir(skillDir, cleanRel);
  if (action === "delete") {
    if (cleanRel === "SKILL.md") {
      return { ok: false, relPath: cleanRel, message: "Cannot delete main SKILL.md; delete the entire skill instead." };
    }
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
      return { ok: true, relPath: cleanRel, message: `Deleted subfile ${cleanRel}` };
    }
    return { ok: false, relPath: cleanRel, message: `Subfile ${cleanRel} not found` };
  }
  writeSkillTextFile(skillDir, cleanRel, content);
  return { ok: true, relPath: cleanRel, message: `Saved ${cleanRel}` };
}

function assertInsideSkillDir(skillDir: string, relPath: string): string {
  const root = path.resolve(skillDir);
  const target = path.resolve(root, relPath || ".");
  const rel = path.relative(root, target);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path traversal blocked: ${relPath}`);
  }
  return target;
}

export function listSkillFilesTree(skillDir: string): string[] {
  if (!fs.existsSync(skillDir)) return [];
  const files: string[] = [];
  const walk = (cur: string, prefix: string) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === ".harness-meta.json" || ent.name === "node_modules") continue;
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(path.join(cur, ent.name), rel);
      } else {
        files.push(rel);
      }
    }
  };
  walk(skillDir, "");
  return files.sort();
}

export function readSkillTextFile(skillDir: string, relPath = "SKILL.md"): string {
  const target = assertInsideSkillDir(skillDir, relPath);
  const stat = fs.statSync(target);
  if (stat.size > MAX_SKILL_TEXT_BYTES) {
    throw new Error(`File exceeds ${MAX_SKILL_TEXT_BYTES} byte limit`);
  }
  return fs.readFileSync(target, "utf8");
}

export function writeSkillTextFile(
  skillDir: string,
  relPath: string,
  content: string,
): void {
  const target = assertInsideSkillDir(skillDir, relPath);
  if (Buffer.byteLength(content, "utf8") > MAX_SKILL_TEXT_BYTES) {
    throw new Error(`Content exceeds ${MAX_SKILL_TEXT_BYTES} byte limit`);
  }
  if (path.basename(target) === "SKILL.md") {
    const parsed = parseSkillFrontmatter(content);
    if (!parsed) {
      throw new Error("SKILL.md must keep valid YAML frontmatter with name and description");
    }
  }
  atomicWriteTextSync(target, content);
}
