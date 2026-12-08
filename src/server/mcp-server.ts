import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  exportMemoryBundle,
  importMemoryBundle,
} from "../core/backup-transfer";
import {
  atomicWriteJsonSync,
  canonicalizePath,
  getBrainRoot,
  getGeminiConfigDir,
  getHomeDir,
  loadSettings,
  readJsonSafeSync,
  resolveDataDir,
  saveSettings,
  todayDateStr,
} from "../core/fs-lock";
import { getGitSyncStatus, syncProjectMemoryWithGit } from "../core/git-sync";
import {
  detectGitBranch,
  getProjectMemoryDir,
  getProjectMetaById,
  listGitBranches,
  listRegisteredProjects,
  resolveProjectIdentity,
  switchProjectStorageMode,
} from "../core/git-utils";
import {
  addTrackEntry,
  consumeSuggestion,
  listDailyLogDates,
  listSuggestions,
  loadSessionState,
  moveEntryBetweenTrackAndArchive,
  promoteOrDemoteMemoryEntry,
  proposeSuggestion,
  queryMemoryEntries,
  readTrackEntries,
  rejectSuggestion,
  removeTrackEntry,
  saveSessionState,
  updateTrackEntry,
} from "../core/memory-store";
import {
  deleteNativeRule,
  exportMemoryEntryToNativeRule,
  importNativeRuleToCleanMemory,
  inspectNativeRules,
  migrateNativeRuleScope,
  saveNativeRule,
} from "../core/native-rules";
import {
  isTopLevelTranscript,
  primeWindowTitleOnce,
  resolveFocusedConversation,
  resolveWorkspaceForConversation,
} from "../core/session-follower";
import {
  approvePendingSkill,
  createDirectSkill,
  createPendingSkill,
  deleteUserSkill,
  forkSkillToScope,
  isValidSkillName,
  listAllSkills,
  listSkillFilesTree,
  manageSkillSubfile,
  migrateSkillScope,
  readSkillTextFile,
  rejectPendingSkill,
  toggleSkillEnabled,
  writeSkillTextFile,
} from "../core/skill-manager";
import {
  addTodoItem,
  listAllTodosForUI,
  listSmartTodos,
  removeTodoById,
  updateTodoById,
} from "../core/todo-store";
import { translateText } from "../core/translator";
import type {
  ActiveSessionInfo,
  HarnessSettings,
  MemoryTrack,
  ProjectMeta,
  SuggestionTarget,
  TodoQuadrant,
  TodoStatus,
  TodoTrack,
} from "../core/types";
import {
  getFullStepPayload,
  loadConversationTrajectory,
  toggleBookmark,
} from "../trace/trajectory";

export const APP_URI = "ui://memory-harness/app.html";
export const APP_MIME = "text/html;profile=mcp-app";
const SERVER_NAME = "memory-harness";
const SERVER_VERSION = "0.4.0";
const SUPPORTED_PROTOCOLS = new Set(["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]);

interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

const CORE_MODEL_TOOLS: ToolDef[] = [
  {
    name: "open_memory_harness",
    title: "Memory Harness",
    description:
      "Open or refresh the Memory Harness workbench (Aux Pane / Global) for live session-following trajectory inspection, Project <-> Global skill & native rule management, zero-pollution auto work logs, and persistent todos.",
    inputSchema: {
      type: "object",
      properties: {
        tab: {
          type: "string",
          enum: ["trace", "skills", "memory", "todos", "settings"],
        },
        conversationId: { type: "string" },
        workspacePath: { type: "string" },
      },
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: APP_URI, visibility: ["model", "app"] },
      "com.google.antigravity/ui": {
        entrypoints: [
          { type: "aux_pane", title: "Memory Harness" },
          { type: "global", title: "Memory Harness" },
        ],
      },
    },
  },
  {
    name: "memory",
    title: "5-Track Memory",
    description:
      "Query or update 5-track memory (user, memory, key, project, daily). Propose durable user/memory/key facts into the quarantine approval queue; review_status checks/completes periodic review.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "propose", "add", "archive", "review_status"],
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
            "todo-daily",
          ],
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
        conversationId: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "skill_manage",
    title: "Project & Global Skills",
    description:
      "List, read, propose new (quarantine), patch (requires prior read), or toggle project (.agents/skills) and global (~/.gemini/config/skills) skills.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "read", "create", "patch", "toggle"],
        },
        name: { type: "string" },
        targetScope: { type: "string", enum: ["project", "global"] },
        content: { type: "string" },
        reason: { type: "string" },
        enabled: { type: "boolean" },
        workspacePath: { type: "string" },
        conversationId: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
  {
    name: "dtodo",
    title: "4-Track Todo",
    description:
      "Manage 4-track persistent cross-session todos (project, work, life, daily). Default list returns at most 8 prioritized active/due items; use all=true for full view.",
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["list", "add", "done", "update", "remove"],
        },
        target: { type: "string", enum: ["project", "work", "life", "daily"] },
        id: { type: "string" },
        text: { type: "string" },
        quadrant: { type: "string", enum: ["q1", "q2", "q3", "q4"] },
        due: { type: "string" },
        cat: { type: "string" },
        status: { type: "string", enum: ["pending", "doing", "done", "blocked", "cancelled"] },
        all: { type: "boolean" },
        workspacePath: { type: "string" },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
];

const APP_ONLY_NAMES = [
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
  "app_system_action",
] as const;

const APP_ONLY_TOOLS: ToolDef[] = APP_ONLY_NAMES.map((name) => ({
  name,
  title: name,
  description: `App-only UI handler: ${name}`,
  inputSchema: { type: "object", additionalProperties: true },
  _meta: { ui: { visibility: ["app"] } },
}));

export class MemoryHarnessServer {
  private readonly dataDir: string;
  private readonly appHtmlPath: string;
  private workspaceRoots: string[] = [];
  private useContentLength = false;

  constructor(dataDir: string, appHtmlPath?: string) {
    this.dataDir = dataDir;
    if (appHtmlPath) {
      this.appHtmlPath = appHtmlPath;
    } else {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const sameDir = path.join(here, "app.html");
      const distDir = path.resolve(here, "..", "..", "dist", "app.html");
      this.appHtmlPath = fs.existsSync(sameDir) ? sameDir : distDir;
    }
  }

  public setWorkspaceRoots(roots: string[]): void {
    this.workspaceRoots = roots.filter(Boolean);
  }

  private resolveActiveWorkspace(explicitWs?: string | null): string | null {
    if (explicitWs && explicitWs.trim()) return explicitWs.trim();
    const active = readJsonSafeSync<ActiveSessionInfo | null>(
      path.join(this.dataDir, "active_session.json"),
      null,
    );
    if (active?.workspacePath?.trim()) return active.workspacePath.trim();
    if (this.workspaceRoots.length > 0) return this.workspaceRoots[0]!;
    const projects = listRegisteredProjects(this.dataDir);
    return projects[0]?.path || null;
  }

  private resolveProject(
    projectId?: string | null,
    explicitWs?: string | null,
  ): ProjectMeta | null {
    if (projectId && projectId.trim()) {
      const found = getProjectMetaById(projectId.trim(), this.dataDir);
      if (found) return found;
    }
    const ws = this.resolveActiveWorkspace(explicitWs);
    return ws ? resolveProjectIdentity(ws, this.dataDir) : null;
  }

  private statStamp(p: string): string {
    try {
      if (!p || !fs.existsSync(p)) return "0";
      const st = fs.statSync(p);
      return `${st.size}:${Math.trunc(st.mtimeMs)}`;
    } catch {
      return "0";
    }
  }

  private computeStateDigest(
    convId: string,
    projectMeta: ProjectMeta | null,
    isRunning: boolean,
  ): string {
    const brainTp = convId
      ? path.join(getBrainRoot(), convId, ".system_generated", "logs", "transcript.jsonl")
      : "";
    const projDir = projectMeta ? getProjectMemoryDir(projectMeta, this.dataDir) : "";
    const ws = projectMeta?.path || "";
    const geminiConfig = getGeminiConfigDir();
    const parts = [
      convId || "-",
      projectMeta?.id || "-",
      isRunning ? "1" : "0",
      this.statStamp(brainTp),
      this.statStamp(path.join(this.dataDir, "suggestions.json")),
      this.statStamp(path.join(this.dataDir, "state_meta.json")),
      this.statStamp(path.join(this.dataDir, "settings.json")),
      this.statStamp(path.join(this.dataDir, "pending-skills")),
      projDir ? this.statStamp(path.join(projDir, "KEY.md")) : "0",
      projDir ? this.statStamp(path.join(projDir, "PROJECT_LOG.md")) : "0",
      projDir ? this.statStamp(path.join(projDir, "TODOS.md")) : "0",
      ws ? this.statStamp(path.join(ws, ".agents", "skills")) : "0",
      ws ? this.statStamp(path.join(ws, ".agents", "rules")) : "0",
      this.statStamp(path.join(geminiConfig, "skills")),
      this.statStamp(path.join(geminiConfig, "rules")),
    ];
    return parts.join("|");
  }

  private captureHostHint(
    args: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ): void {
    const metaConv =
      (typeof meta?.conversationId === "string" && meta.conversationId) ||
      (typeof meta?.["com.google.antigravity/conversationId"] === "string" &&
        String(meta["com.google.antigravity/conversationId"])) ||
      "";
    const candidateConv =
      (typeof args.conversationId === "string" ? args.conversationId.trim() : "") ||
      metaConv.trim();
    const candidateWs =
      (typeof args.workspacePath === "string" ? args.workspacePath.trim() : "") ||
      (typeof meta?.workspacePath === "string" ? meta.workspacePath.trim() : "");

    if (!candidateConv && !candidateWs) return;
    if (candidateConv) {
      const tp = path.join(getBrainRoot(), candidateConv, ".system_generated", "logs", "transcript.jsonl");
      if (fs.existsSync(tp) && !isTopLevelTranscript(tp).topLevel) {
        return;
      }
    }

    const activeFile = path.join(this.dataDir, "active_session.json");
    const prev = readJsonSafeSync<ActiveSessionInfo | null>(activeFile, null);
    const resolvedWs =
      candidateWs ||
      (candidateConv ? resolveWorkspaceForConversation(candidateConv, this.dataDir) || "" : "") ||
      prev?.workspacePath ||
      "";
    const proj = resolvedWs ? resolveProjectIdentity(resolvedWs, this.dataDir) : null;
    atomicWriteJsonSync(activeFile, {
      conversationId: candidateConv || prev?.conversationId || "",
      workspacePath: proj?.path || resolvedWs,
      projectId: proj?.id || prev?.projectId || "",
      projectName: proj?.name || (resolvedWs ? path.basename(resolvedWs) : prev?.projectName || ""),
      title: candidateConv === prev?.conversationId ? prev?.title : undefined,
      isRunning: prev?.isRunning ?? false,
      lsAddress: prev?.lsAddress,
      csrfToken: prev?.csrfToken,
      updatedAt: Date.now(),
    });
  }

  private async resolveSessionAndProject(args: Record<string, unknown>) {
    const followActive = args.followActive !== false;
    const reqConvId =
      typeof args.conversationId === "string" && args.conversationId.trim()
        ? args.conversationId.trim()
        : undefined;
    const reqProjectId =
      typeof args.projectId === "string" && args.projectId.trim()
        ? args.projectId.trim()
        : undefined;
    const reqWs =
      typeof args.workspacePath === "string" && args.workspacePath.trim()
        ? args.workspacePath.trim()
        : undefined;

    const enableWatcher = Boolean(args._enableWatcher);
    if (enableWatcher) {
      await primeWindowTitleOnce(220);
    }

    const resolvedCur = await resolveFocusedConversation(this.dataDir, {
      pinnedConvId: reqConvId || null,
      followActive: reqConvId ? false : followActive,
      preferredWorkspacePath: reqWs || this.resolveActiveWorkspace(),
      enableWindowWatcher: enableWatcher,
    });

    let activeProject: ProjectMeta | null = null;
    let activeWs: string | null = null;

    if (reqProjectId && (!followActive || reqConvId)) {
      activeProject = getProjectMetaById(reqProjectId, this.dataDir);
      activeWs = activeProject?.path || null;
    }

    if (!activeProject) {
      const convWs =
        resolvedCur.workspacePath ||
        (resolvedCur.activeConvId
          ? resolveWorkspaceForConversation(resolvedCur.activeConvId, this.dataDir)
          : null) ||
        reqWs ||
        this.resolveActiveWorkspace();
      if (convWs) {
        activeProject = resolveProjectIdentity(convWs, this.dataDir);
        activeWs = activeProject?.path || canonicalizePath(convWs);
      }
    }

    return { resolvedCur, activeProject, activeWs };
  }

  private readAgentsRulesText(): string {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const candidates = [
      path.resolve(here, "../rules/AGENTS.md"),
      path.resolve(here, "../../rules/AGENTS.md"),
      path.join(getHomeDir(), ".gemini", "config", "plugins", "memory-harness", "rules", "AGENTS.md"),
      path.join(getHomeDir(), ".gemini", "config", "plugins", "agy-memory-harness", "rules", "AGENTS.md"),
    ];
    for (const cand of candidates) {
      try {
        if (fs.existsSync(cand)) return fs.readFileSync(cand, "utf8");
      } catch {
        // Ignore
      }
    }
    return "";
  }

  private async buildBootstrapPayload(args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const settings = loadSettings(this.dataDir);
    const { resolvedCur, activeProject, activeWs } = await this.resolveSessionAndProject({
      ...args,
      _enableWatcher: args._enableWatcher !== false,
    });

    const currentBranch = activeWs ? detectGitBranch(activeWs) : null;
    const gitBranches = activeWs ? listGitBranches(activeWs) : [];
    const projects = listRegisteredProjects(this.dataDir);

    const activeConvId = resolvedCur.activeConvId;
    const currentSessionConvId = resolvedCur.currentSessionConvId;

    const trajectory = activeConvId
      ? loadConversationTrajectory(activeConvId, this.dataDir)
      : null;

    const userRead = readTrackEntries("user", this.dataDir);
    const memRead = readTrackEntries("memory", this.dataDir);
    const userArchive = readTrackEntries("user-archive", this.dataDir).entries;
    const memoryArchive = readTrackEntries("memory-archive", this.dataDir).entries;

    const dailyDates = listDailyLogDates(this.dataDir);
    const selectedDailyDate =
      typeof args.dailyDate === "string" && args.dailyDate.trim()
        ? args.dailyDate.trim()
        : dailyDates[0] || todayDateStr();
    const dailyRead = readTrackEntries("daily", this.dataDir, { date: selectedDailyDate });

    const keyRead = activeProject
      ? readTrackEntries("key", this.dataDir, { projectMeta: activeProject })
      : { filePath: "", entries: [], raw: "" };
    const keyArchive = activeProject
      ? readTrackEntries("key-archive", this.dataDir, { projectMeta: activeProject }).entries
      : [];
    const projectLogRead = activeProject
      ? readTrackEntries("project", this.dataDir, { projectMeta: activeProject })
      : { filePath: "", entries: [], raw: "" };

    const suggestions = listSuggestions(this.dataDir);
    const skills = listAllSkills(this.dataDir, activeWs);
    const nativeRules = inspectNativeRules(activeWs);
    const todos = listAllTodosForUI(this.dataDir, {
      workspacePath: activeWs,
      projectMeta: activeProject,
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
          agentsRules: this.readAgentsRulesText(),
        },
        projectMemoryDir: activeProject ? getProjectMemoryDir(activeProject, this.dataDir) : "",
        globalDir: path.join(this.dataDir, "global"),
      },
      suggestions,
      skills,
      todos,
      gitSyncStatus,
    };
  }

  public getToolsList(): ToolDef[] {
    return [...CORE_MODEL_TOOLS, ...APP_ONLY_TOOLS];
  }

  public handleToolCall(
    name: string,
    args: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ): Promise<{ content: Array<{ type: string; text: string }>; structuredContent?: unknown; isError?: boolean }> {
    return this._handleToolCallInternal(name, args, meta);
  }

  private async _handleToolCallInternal(
    name: string,
    args: Record<string, unknown>,
    meta?: Record<string, unknown>,
  ): Promise<{ content: Array<{ type: string; text: string }>; structuredContent?: unknown; isError?: boolean }> {
    try {
      if (!name.startsWith("app_")) {
        this.captureHostHint(args, meta);
      }

      if (name === "open_memory_harness") {
        const payload = await this.buildBootstrapPayload({
          ...args,
          followActive: !args.conversationId,
          _enableWatcher: true,
        });
        const sugCount = Array.isArray(payload.suggestions) ? payload.suggestions.length : 0;
        const projName = (payload.activeProject as ProjectMeta | null)?.name || "Global";
        return {
          content: [
            {
              type: "text",
              text: `Memory Harness workbench ready (Project: ${projName}, Pending suggestions: ${sugCount}, Branch: ${(payload.currentBranch as string) || "none"}).`,
            },
          ],
          structuredContent: {
            initialTab: typeof args.tab === "string" ? args.tab : undefined,
            activeProjectId: (payload.activeProject as ProjectMeta | null)?.id || undefined,
            activeConvId: (payload.activeConvId as string) || undefined,
          },
          isError: false,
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

      // App-only handlers
      if (name === "app_poll_state") {
        const { resolvedCur, activeProject, activeWs } = await this.resolveSessionAndProject({
          ...args,
          _enableWatcher: true,
        });
        const stateDigest = this.computeStateDigest(
          resolvedCur.activeConvId,
          activeProject,
          resolvedCur.isRunning,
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
            stateDigest,
          },
          isError: false,
        };
      }

      if (name === "app_bootstrap") {
        const payload = await this.buildBootstrapPayload({
          ...args,
          _enableWatcher: args._enableWatcher !== false,
        });
        return { content: [{ type: "text", text: "ok" }], structuredContent: payload, isError: false };
      }

      if (name === "app_get_trajectory") {
        const { resolvedCur, activeProject, activeWs } = await this.resolveSessionAndProject({
          ...args,
          _enableWatcher: true,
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
            nativeRules: inspectNativeRules(activeWs),
          },
          isError: false,
        };
      }

      if (name === "app_translate_text") {
        const text = typeof args.text === "string" ? args.text : "";
        const targetLang = args.targetLang === "en" ? "en" : "zh-CN";
        const res = await translateText(text, this.dataDir, { targetLang });
        return {
          content: [{ type: "text", text: res.ok ? res.translated : res.error || "Translation failed" }],
          structuredContent: res,
          isError: !res.ok,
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
          isError: false,
        };
      }

      if (name === "app_bookmark") {
        const action = String(args.action || "toggle");
        const cid = String(args.conversationId || "");
        const turnIndex = Number(args.turnIndex || 1);
        const stepIndex = Number(args.stepIndex || 0);
        if (action === "to_memory") {
          const proj = this.resolveProject(
            typeof args.projectId === "string" ? args.projectId : undefined,
            undefined,
          );
          const target = (String(args.target || "key") as SuggestionTarget) || "key";
          const res = proposeSuggestion(this.dataDir, {
            kind: "memory",
            target,
            content: String(args.preview || args.title || ""),
            summary: typeof args.title === "string" ? args.title : undefined,
            workspacePath: proj?.path || null,
            reason: `Promoted from conversation ${cid.slice(0, 8)} Turn #${turnIndex}`,
          });
          return {
            content: [{ type: "text", text: "Proposed bookmark to memory queue" }],
            structuredContent: { suggestion: res.item, suggestions: listSuggestions(this.dataDir) },
            isError: false,
          };
        }
        const res = toggleBookmark(this.dataDir, {
          conversationId: cid,
          turnIndex,
          stepIndex,
          title: String(args.title || `Turn #${turnIndex}`),
          preview: String(args.preview || ""),
        });
        return {
          content: [{ type: "text", text: res.action }],
          structuredContent: res,
          isError: false,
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
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return { content: [{ type: "text", text: msg }], isError: true };
    }
  }

  private execMemoryTool(args: Record<string, unknown>) {
    const action = String(args.action || "");
    const target = String(args.target || "project");
    const ws = this.resolveActiveWorkspace(
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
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
          content: [{ type: "text", text: JSON.stringify({ due: false, turnsSinceReview: 0 }) }],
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
              reviewInterval: settings.reviewInterval,
            }),
          },
        ],
      };
    }

    if (action === "list") {
      if (
        target !== "user" &&
        target !== "memory" &&
        target !== "key" &&
        target !== "project" &&
        target !== "daily" &&
        target !== "user-archive" &&
        target !== "memory-archive" &&
        target !== "key-archive"
      ) {
        return { content: [{ type: "text", text: `Unsupported list target: ${target}` }], isError: true };
      }
      const items = queryMemoryEntries(target, this.dataDir, {
        workspacePath: ws,
        filter: typeof args.filter === "string" ? args.filter : undefined,
        branch: typeof args.branch === "string" ? args.branch : undefined,
        since: typeof args.since === "string" ? args.since : undefined,
        until: typeof args.until === "string" ? args.until : undefined,
        date: typeof args.date === "string" ? args.date : undefined,
        limit: typeof args.limit === "number" ? args.limit : 25,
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
                  body: e.body,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (action === "propose" || (action === "add" && !settings.directWriteMemory && !args.forceDirect && (target === "user" || target === "memory" || target === "key"))) {
      const content = typeof args.content === "string" ? args.content : "";
      const validTargets = new Set<SuggestionTarget>([
        "user",
        "memory",
        "key",
        "todo-project",
        "todo-work",
        "todo-life",
        "todo-daily",
      ]);
      const sugTarget = validTargets.has(target as SuggestionTarget)
        ? (target as SuggestionTarget)
        : "key";
      const isTodo = sugTarget.startsWith("todo-");
      const res = proposeSuggestion(this.dataDir, {
        kind: isTodo ? "todo" : "memory",
        target: sugTarget,
        content,
        summary: typeof args.summary === "string" ? args.summary : undefined,
        branches: Array.isArray(args.branches) ? (args.branches as string[]) : null,
        workspacePath: ws,
        reason: typeof args.reason === "string" ? args.reason : undefined,
      });
      return {
        content: [
          {
            type: "text",
            text: `Queued ${sugTarget} suggestion (${res.item.id}, count=${res.item.count}). User can approve it in Memory Harness.`,
          },
        ],
      };
    }

    if (action === "add") {
      if (target !== "user" && target !== "memory" && target !== "key" && target !== "project" && target !== "daily") {
        return { content: [{ type: "text", text: `Invalid add target: ${target}` }], isError: true };
      }
      const res = addTrackEntry(target, this.dataDir, {
        content: String(args.content || ""),
        summary: typeof args.summary === "string" ? args.summary : undefined,
        branches: Array.isArray(args.branches) ? (args.branches as string[]) : null,
        workspacePath: ws,
        date: typeof args.date === "string" ? args.date : undefined,
      });
      return {
        content: [
          {
            type: "text",
            text: res.deduplicated
              ? `Similar entry already exists in ${target} (${res.entry.id}).`
              : `Added entry ${res.entry.id} to ${target}.`,
          },
        ],
      };
    }

    if (action === "archive") {
      const entryId = String(args.entryId || "").trim();
      if (!entryId) return { content: [{ type: "text", text: "entryId required" }], isError: true };
      if (target !== "user" && target !== "memory" && target !== "key") {
        return { content: [{ type: "text", text: "archive supports user, memory, key" }], isError: true };
      }
      const res = moveEntryBetweenTrackAndArchive(target, this.dataDir, entryId, {
        workspacePath: ws,
      });
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }

    return { content: [{ type: "text", text: `Unsupported memory action: ${action}` }], isError: true };
  }

  private execSkillTool(args: Record<string, unknown>) {
    const action = String(args.action || "list");
    const ws = this.resolveActiveWorkspace(
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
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
                  description: s.description,
                })),
              },
              null,
              2,
            ),
          },
        ],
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
        reason: typeof args.reason === "string" ? args.reason : undefined,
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
                text: `Read-before-write guard: call skill_manage(action="read", name="${name}") before patching.`,
              },
            ],
            isError: true,
          };
        }
      }
      const all = listAllSkills(this.dataDir, ws);
      const match = all.find(
        (s) => s.name === name && (s.scope === "project" || s.scope === "global" || s.scope === "pending"),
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
        ws,
      );
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }

    return { content: [{ type: "text", text: `Unknown skill action: ${action}` }], isError: true };
  }

  private execTodoTool(args: Record<string, unknown>) {
    const action = String(args.action || "list");
    const ws = this.resolveActiveWorkspace(
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
    );

    if (action === "list") {
      const items = listSmartTodos(this.dataDir, {
        workspacePath: ws,
        all: Boolean(args.all),
        track: typeof args.target === "string" ? (args.target as TodoTrack) : undefined,
        status: typeof args.status === "string" ? (args.status as TodoStatus) : undefined,
        quadrant: typeof args.quadrant === "string" ? (args.quadrant as TodoQuadrant) : undefined,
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
                  text: i.text,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    }

    if (action === "add") {
      const track = (typeof args.target === "string" ? args.target : ws ? "project" : "work") as TodoTrack;
      const item = addTodoItem(track, this.dataDir, {
        text: String(args.text || ""),
        quadrant: typeof args.quadrant === "string" ? (args.quadrant as TodoQuadrant) : null,
        due: typeof args.due === "string" ? args.due : null,
        cat: typeof args.cat === "string" ? args.cat : null,
        workspacePath: ws,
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
          status: typeof args.status === "string" ? (args.status as TodoStatus) : undefined,
          text: typeof args.text === "string" ? args.text : undefined,
          quadrant: typeof args.quadrant === "string" ? (args.quadrant as TodoQuadrant) : undefined,
          due: typeof args.due === "string" ? args.due : undefined,
          cat: typeof args.cat === "string" ? args.cat : undefined,
        },
        { workspacePath: ws },
      );
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    if (action === "remove") {
      const res = removeTodoById(this.dataDir, id, { workspacePath: ws });
      return { content: [{ type: "text", text: res.message }], isError: !res.ok };
    }
    return { content: [{ type: "text", text: `Unsupported dtodo action: ${action}` }], isError: true };
  }

  private async execAppMemoryAction(args: Record<string, unknown>) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : undefined,
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : undefined;
    const bootstrapArgs = {
      projectId: proj?.id,
      conversationId: convIdArg,
      followActive: args.followActive,
    };

    if (action === "approve") {
      const id = String(args.id || "");
      const item = consumeSuggestion(this.dataDir, id);
      if (!item) return { content: [{ type: "text", text: "Suggestion not found" }], isError: true };
      const target = (typeof args.target === "string" ? args.target : item.target) as SuggestionTarget;
      const content = typeof args.content === "string" && args.content.trim() ? args.content : item.content;
      const summary = typeof args.summary === "string" ? args.summary : item.summary;
      const branches = Array.isArray(args.branches) ? (args.branches as string[]) : item.branches;

      if (target.startsWith("todo-")) {
        const todoTrack = target.replace("todo-", "") as TodoTrack;
        addTodoItem(todoTrack, this.dataDir, {
          text: content,
          quadrant: (args.quadrant as TodoQuadrant) ?? item.quadrant ?? null,
          due: (args.due as string) ?? item.due ?? null,
          cat: item.cat ?? null,
          workspacePath: item.workspacePath || ws,
        });
      } else if (args.exportAsNativeRule === "project" || args.exportAsNativeRule === "global") {
        const ruleScope = args.exportAsNativeRule;
        const ruleName = summary || `sug-${item.id}`;
        const saved = saveNativeRule({
          scope: ruleScope,
          fileName: ruleName,
          content: `# ${summary || item.id}\n\n${content}`,
          workspacePath: item.workspacePath || ws,
        });
        if (!saved.ok) {
          return { content: [{ type: "text", text: saved.message }], isError: true };
        }
      } else {
        addTrackEntry(target as MemoryTrack, this.dataDir, {
          content,
          summary,
          branches,
          workspacePath: target === "key" ? item.workspacePath || ws : null,
          projectMeta: target === "key" ? (item.workspacePath ? undefined : proj) : null,
        });
      }
      return {
        content: [{ type: "text", text: "Approved" }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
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
          originalTrack: item.target.replace("todo-", "") as TodoTrack,
        });
      } else {
        const archiveMap: Record<string, "user-archive" | "memory-archive" | "key-archive"> = {
          user: "user-archive",
          memory: "memory-archive",
          key: "key-archive",
        };
        const archTrack = archiveMap[item.target] || "memory-archive";
        addTrackEntry(archTrack, this.dataDir, {
          content: item.content,
          summary: item.summary,
          branches: item.branches,
          workspacePath: item.workspacePath || ws,
          projectMeta: proj,
          skipDedup: true,
        });
      }
      return {
        content: [{ type: "text", text: "Archived" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
      };
    }

    if (action === "reject") {
      rejectSuggestion(this.dataDir, String(args.id || ""));
      return {
        content: [{ type: "text", text: "Rejected" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
      };
    }

    if (action === "batch_approve" || action === "batch_reject") {
      const ids = Array.isArray(args.ids) ? (args.ids as string[]) : [];
      for (const id of ids) {
        if (action === "batch_reject") {
          rejectSuggestion(this.dataDir, id);
        } else {
          await this.execAppMemoryAction({ action: "approve", id, projectId: proj?.id, conversationId: convIdArg });
        }
      }
      return {
        content: [{ type: "text", text: "Batch processed" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
      };
    }

    if (action === "add_entry") {
      const track = String(args.track || "key") as MemoryTrack;
      addTrackEntry(track, this.dataDir, {
        content: String(args.content || ""),
        summary: typeof args.summary === "string" ? args.summary : undefined,
        branches: Array.isArray(args.branches) ? (args.branches as string[]) : null,
        workspacePath: ws,
        projectMeta: proj,
        skipDedup: Boolean(args.skipDedup),
      });
      return {
        content: [{ type: "text", text: "Added" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
      };
    }

    if (action === "update_entry") {
      const track = String(args.track || "key") as MemoryTrack;
      const res = updateTrackEntry(track, this.dataDir, String(args.entryId || ""), {
        content: typeof args.content === "string" ? args.content : undefined,
        summary: args.summary !== undefined ? (args.summary as string | null) : undefined,
        branches: args.branches !== undefined ? (args.branches as string[] | null) : undefined,
        workspacePath: ws,
        projectMeta: proj,
        date: typeof args.date === "string" ? args.date : undefined,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok,
      };
    }

    if (action === "delete_entry") {
      const track = String(args.track || "key") as MemoryTrack;
      const res = removeTrackEntry(track, this.dataDir, String(args.entryId || ""), {
        workspacePath: ws,
        projectMeta: proj,
        date: typeof args.date === "string" ? args.date : undefined,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok,
      };
    }

    if (action === "move_archive") {
      const track = String(args.track || "memory") as
        | "user"
        | "memory"
        | "key"
        | "user-archive"
        | "memory-archive"
        | "key-archive";
      const res = moveEntryBetweenTrackAndArchive(track, this.dataDir, String(args.entryId || ""), {
        workspacePath: ws,
        projectMeta: proj,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok,
      };
    }

    if (action === "promote_demote") {
      const fromTrack = args.fromTrack === "memory" ? "memory" : "key";
      const res = promoteOrDemoteMemoryEntry(this.dataDir, {
        fromTrack,
        entryId: String(args.entryId || ""),
        workspacePath: ws,
        projectMeta: proj,
        copyOnly: Boolean(args.copyOnly),
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
        isError: !res.ok,
      };
    }

    if (action === "promote_log_to_key") {
      if (!proj) {
        return { content: [{ type: "text", text: "Bind an active project workspace first." }], isError: true };
      }
      const addRes = addTrackEntry("key", this.dataDir, {
        content: String(args.content || ""),
        summary: typeof args.summary === "string" ? args.summary : undefined,
        branches: Array.isArray(args.branches) ? (args.branches as string[]) : null,
        projectMeta: proj,
      });
      return {
        content: [
          {
            type: "text",
            text: addRes.deduplicated
              ? `KEY.md already contains a very similar entry (${addRes.entry.id})`
              : `Distilled log entry into KEY.md (${addRes.entry.id})`,
          },
        ],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj.id, conversationId: convIdArg }),
      };
    }

    if (action === "switch_storage" && proj) {
      const mode = args.storageMode === "workspace" ? "workspace" : "central";
      const res = switchProjectStorageMode(proj.id, mode, this.dataDir);
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj.id, conversationId: convIdArg }),
        isError: !res.ok,
      };
    }

    if (action === "git_sync" && proj) {
      const res = syncProjectMemoryWithGit(proj, this.dataDir, {
        push: Boolean(args.push),
        remoteUrl: typeof args.remoteUrl === "string" ? args.remoteUrl : undefined,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: {
          syncResult: res,
          ...(await this.buildBootstrapPayload({ projectId: proj.id, conversationId: convIdArg })),
        },
        isError: !res.ok,
      };
    }

    return { content: [{ type: "text", text: `Unknown app_memory_action: ${action}` }], isError: true };
  }

  private async execAppRulesAction(args: Record<string, unknown>) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : undefined,
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : undefined;
    const bootstrapArgs = {
      projectId: proj?.id,
      conversationId: convIdArg,
      followActive: args.followActive,
    };

    if (action === "save_rule") {
      const res = saveNativeRule({
        scope: args.scope === "global" ? "global" : "project",
        fileName: typeof args.fileName === "string" ? args.fileName : undefined,
        targetPath: typeof args.targetPath === "string" ? args.targetPath : undefined,
        content: String(args.content || ""),
        workspacePath: ws,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : undefined,
        isError: !res.ok,
      };
    }

    if (action === "delete_rule") {
      const res = deleteNativeRule({
        scope: args.scope === "global" ? "global" : "project",
        filePath: String(args.filePath || ""),
        workspacePath: ws,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : undefined,
        isError: !res.ok,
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
        move: Boolean(args.move),
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : undefined,
        isError: !res.ok,
      };
    }

    if (action === "export_memory_to_rule") {
      const track =
        args.track === "memory" || args.track === "user" ? args.track : "key";
      const targetScope =
        args.targetScope === "global" || args.targetScope === "project"
          ? args.targetScope
          : track === "key"
            ? "project"
            : "global";
      const res = exportMemoryEntryToNativeRule(this.dataDir, {
        track,
        entryId: String(args.entryId || ""),
        targetScope,
        ruleSlug: typeof args.ruleSlug === "string" ? args.ruleSlug : undefined,
        workspacePath: ws,
        projectMeta: proj,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : undefined,
        isError: !res.ok,
      };
    }

    if (action === "import_rule_to_memory") {
      const targetTrack = args.targetTrack === "memory" ? "memory" : "key";
      const res = importNativeRuleToCleanMemory(this.dataDir, {
        filePath: String(args.filePath || ""),
        targetTrack,
        workspacePath: ws,
        removeRuleFile: Boolean(args.removeRuleFile),
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : undefined,
        isError: !res.ok,
      };
    }

    return { content: [{ type: "text", text: `Unknown app_rules_action: ${action}` }], isError: true };
  }

  private async execAppSkillAction(args: Record<string, unknown>) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : undefined,
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : undefined;
    const bootstrapArgs = {
      projectId: proj?.id,
      conversationId: convIdArg,
      followActive: args.followActive,
    };

    if (action === "create_direct") {
      const scope = args.scope === "global" ? "global" : "project";
      const res = createDirectSkill(this.dataDir, {
        name: String(args.name || ""),
        description: String(args.description || ""),
        body: typeof args.body === "string" ? args.body : undefined,
        scope,
        workspacePath: ws,
        extraFiles: Array.isArray(args.extraFiles)
          ? (args.extraFiles as Array<{ relPath: string; content: string }>)
          : undefined,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok
          ? {
              createdSkillDir: res.skillDir,
              ...(await this.buildBootstrapPayload(bootstrapArgs)),
            }
          : undefined,
        isError: !res.ok,
      };
    }
    if (action === "delete_skill") {
      const scope = args.scope === "global" ? "global" : "project";
      const res = deleteUserSkill(this.dataDir, {
        name: String(args.name || ""),
        scope,
        workspacePath: ws,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok ? await this.buildBootstrapPayload(bootstrapArgs) : undefined,
        isError: !res.ok,
      };
    }
    if (action === "manage_subfile") {
      const subAction = args.subAction === "delete" ? "delete" : "write";
      const res = manageSkillSubfile(
        String(args.dirPath || ""),
        String(args.relPath || ""),
        subAction,
        typeof args.content === "string" ? args.content : "",
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok
          ? {
              files: listSkillFilesTree(String(args.dirPath || "")),
              ...(await this.buildBootstrapPayload(bootstrapArgs)),
            }
          : undefined,
        isError: !res.ok,
      };
    }
    if (action === "approve") {
      const res = approvePendingSkill(
        this.dataDir,
        String(args.name || ""),
        args.targetScope === "project" || args.targetScope === "global"
          ? args.targetScope
          : undefined,
        ws,
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok,
      };
    }
    if (action === "reject") {
      const res = rejectPendingSkill(this.dataDir, String(args.name || ""));
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok,
      };
    }
    if (action === "toggle") {
      const scope = args.scope === "global" ? "global" : "project";
      const res = toggleSkillEnabled(
        this.dataDir,
        String(args.name || ""),
        scope,
        Boolean(args.enable),
        ws,
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok,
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
        Boolean(args.move),
      );
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
        isError: !res.ok,
      };
    }
    if (action === "fork_to_project" || action === "fork_to_scope") {
      const targetScope = args.targetScope === "global" ? "global" : "project";
      const res = forkSkillToScope(this.dataDir, {
        name: String(args.name || ""),
        newName: typeof args.newName === "string" ? args.newName : undefined,
        sourceDirPath: String(args.dirPath || ""),
        targetScope,
        workspacePath: ws,
      });
      return {
        content: [{ type: "text", text: res.message }],
        structuredContent: res.ok
          ? {
              forkedDir: res.destDir,
              ...(await this.buildBootstrapPayload(bootstrapArgs)),
            }
          : undefined,
        isError: !res.ok,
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
        String(args.content || ""),
      );
      return {
        content: [{ type: "text", text: "Saved" }],
        structuredContent: await this.buildBootstrapPayload(bootstrapArgs),
      };
    }
    return { content: [{ type: "text", text: `Unknown app_skill_action: ${action}` }], isError: true };
  }

  private async execAppTodoAction(args: Record<string, unknown>) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : undefined,
      typeof args.workspacePath === "string" ? args.workspacePath : undefined,
    );
    const ws = proj?.path || null;
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : undefined;

    if (action === "add") {
      addTodoItem((args.track as TodoTrack) || (ws ? "project" : "work"), this.dataDir, {
        text: String(args.text || ""),
        quadrant: (args.quadrant as TodoQuadrant) || null,
        due: typeof args.due === "string" && args.due ? args.due : null,
        cat: typeof args.cat === "string" && args.cat ? args.cat : null,
        workspacePath: ws,
        projectMeta: proj,
      });
    } else if (action === "update") {
      updateTodoById(
        this.dataDir,
        String(args.id || ""),
        {
          status: typeof args.status === "string" ? (args.status as TodoStatus) : undefined,
          text: typeof args.text === "string" ? args.text : undefined,
          quadrant: args.quadrant !== undefined ? (args.quadrant as TodoQuadrant | null) : undefined,
          due: args.due !== undefined ? (args.due as string | null) : undefined,
        },
        { workspacePath: ws, projectMeta: proj },
      );
    } else if (action === "remove") {
      removeTodoById(this.dataDir, String(args.id || ""), { workspacePath: ws, projectMeta: proj });
    }
    return {
      content: [{ type: "text", text: "ok" }],
      structuredContent: await this.buildBootstrapPayload({
        projectId: proj?.id,
        conversationId: convIdArg,
        followActive: args.followActive,
      }),
    };
  }

  private async execAppSystemAction(args: Record<string, unknown>) {
    const action = String(args.action || "");
    const proj = this.resolveProject(
      typeof args.projectId === "string" ? args.projectId : undefined,
      undefined,
    );
    const convIdArg = typeof args.conversationId === "string" ? args.conversationId : undefined;
    if (action === "update_settings") {
      const patch = (args.patch || {}) as Partial<HarnessSettings>;
      saveSettings(this.dataDir, patch);
      this.sendNotification("notifications/tools/list_changed");
      return {
        content: [{ type: "text", text: "Settings saved" }],
        structuredContent: await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg }),
      };
    }
    if (action === "export_backup") {
      const report = exportMemoryBundle(this.dataDir, {
        outputPath: typeof args.outputPath === "string" ? args.outputPath : undefined,
        activeProject: proj,
      });
      return {
        content: [{ type: "text", text: report.message }],
        structuredContent: {
          backupReport: report,
          ...(await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })),
        },
        isError: !report.ok,
      };
    }
    if (action === "import_backup") {
      const report = importMemoryBundle({
        dataDir: this.dataDir,
        sourcePath: String(args.sourcePath || ""),
        activeWorkspacePath: proj?.path || null,
      });
      return {
        content: [{ type: "text", text: report.message }],
        structuredContent: {
          importReport: report,
          ...(await this.buildBootstrapPayload({ projectId: proj?.id, conversationId: convIdArg })),
        },
        isError: !report.ok,
      };
    }
    return { content: [{ type: "text", text: `Unknown system action: ${action}` }], isError: true };
  }

  public async handleJsonRpcMessage(msg: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const msgId = msg.id;
    const method = String(msg.method || "");
    const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<
      string,
      unknown
    >;

    if (msgId === undefined || msgId === null) {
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
            resources: { subscribe: false, listChanged: false },
          },
          serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        },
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
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
      };
    }

    if (method === "resources/read") {
      const uri = String(params.uri || "");
      if (uri !== APP_URI) {
        return {
          jsonrpc: "2.0",
          id: msgId,
          error: { code: -32002, message: `Resource not found: ${uri}` },
        };
      }
      if (!fs.existsSync(this.appHtmlPath)) {
        return {
          jsonrpc: "2.0",
          id: msgId,
          error: { code: -32603, message: `Missing UI HTML at ${this.appHtmlPath}` },
        };
      }
      const html = fs.readFileSync(this.appHtmlPath, "utf8");
      return {
        jsonrpc: "2.0",
        id: msgId,
        result: {
          contents: [
            {
              uri: APP_URI,
              mimeType: APP_MIME,
              text: html,
              _meta: { ui: { prefersBorder: false } },
            },
          ],
        },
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
        result: { tools: this.getToolsList() },
      };
    }

    if (method === "tools/call") {
      const tName = String(params.name || "");
      const tArgs =
        params.arguments && typeof params.arguments === "object"
          ? (params.arguments as Record<string, unknown>)
          : {};
      const tMeta =
        params._meta && typeof params._meta === "object"
          ? (params._meta as Record<string, unknown>)
          : undefined;
      const res = await this.handleToolCall(tName, tArgs, tMeta);
      return { jsonrpc: "2.0", id: msgId, result: res };
    }

    return {
      jsonrpc: "2.0",
      id: msgId,
      error: { code: -32601, message: `Method not found: ${method}` },
    };
  }

  private sendPayload(payload: Record<string, unknown>, forceContentLength?: boolean): void {
    const json = JSON.stringify(payload);
    const useCl = forceContentLength !== undefined ? forceContentLength : this.useContentLength;
    if (useCl) {
      const bytes = Buffer.byteLength(json, "utf8");
      process.stdout.write(`Content-Length: ${bytes}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  }

  private sendNotification(method: string, params?: Record<string, unknown>): void {
    try {
      this.sendPayload({ jsonrpc: "2.0", method, params: params || {} });
    } catch {
      // Ignore if stdout closed
    }
  }

  public startStdio(): void {
    let buffer: Buffer = Buffer.alloc(0);

    const dispatch = async (rawJson: string, isCl: boolean) => {
      this.useContentLength = isCl;
      try {
        const parsed = JSON.parse(rawJson) as Record<string, unknown>;
        const resp = await this.handleJsonRpcMessage(parsed);
        if (resp) this.sendPayload(resp, isCl);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.sendPayload(
          { jsonrpc: "2.0", id: null, error: { code: -32700, message: `Parse error: ${msg}` } },
          isCl,
        );
      }
    };

    const drain = () => {
      while (buffer.length > 0) {
        let off = 0;
        while (off < buffer.length && (buffer[off] === 0x20 || buffer[off] === 0x09 || buffer[off] === 0x0a || buffer[off] === 0x0d)) {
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

        const nl = buffer.indexOf(0x0a);
        if (nl === -1) break;
        const line = buffer.subarray(0, nl).toString("utf8").trim();
        buffer = buffer.subarray(nl + 1);
        if (line) void dispatch(line, false);
      }
    };

    process.stdin.on("data", (chunk: Buffer | string) => {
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
}

function parseCliDataDir(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith("--data-dir=")) return a.slice("--data-dir=".length);
    if (a === "--data-dir" && argv[i + 1]) return argv[i + 1];
  }
  return undefined;
}

const isEntryPoint =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  (process.argv[1].endsWith("mcp-server.mjs") || process.argv[1].endsWith("mcp-server.ts"));

if (isEntryPoint) {
  const dataDir = resolveDataDir(parseCliDataDir(process.argv.slice(2)));
  const server = new MemoryHarnessServer(dataDir);
  server.startStdio();
}
