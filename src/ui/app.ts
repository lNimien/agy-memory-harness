import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "./vendor/ext-apps.js";
import {
  type UIState,
  esc,
  getTranslationSource,
  renderTranslationBlock,
  setTranslationSource,
} from "./helpers";
import { hasEnglishContent } from "./i18n";
import { brandLogoSvg, icon, tabBadgeIcon } from "./icons";
import { renderTraceTab } from "./tab-trace";
import { renderSkillsTab } from "./tab-skills";
import { renderMemoryRulesTab } from "./tab-memory-rules";
import { renderTodosTab } from "./tab-todos";
import { renderSettingsTab } from "./tab-settings-guide";

const state: UIState = {
  activeTab: "trace",
  uiLang: "en",
  uiTheme: "auto",
  autoFollow: true,
  pinnedConvId: null,
  pinnedProjectId: null,
  sessionMenuOpen: false,
  lastStateDigest: "",
  traceSearch: "",
  expandedTurns: {},
  selectedTraceItem: { kind: "init" },
  inspectorSubTab: "detail",
  convStack: [],
  skillSubTab: "dual",
  skillSearch: "",
  selectedSkillDir: null,
  selectedSkillName: "",
  selectedSkillScope: "project",
  selectedSkillFiles: [],
  selectedSkillFileRel: "SKILL.md",
  selectedSkillFileContent: "",
  createSkillModal: null,
  memorySubTab: "suggestions",
  memoryViewMode: "pretty",
  memorySearch: "",
  memoryPage: 1,
  selectedDailyDate: "",
  selectedKeyBranches: [],
  sugScopeFilter: "relevant",
  ruleEditorModal: null,
  todoView: "quadrant",
  todoTrack: "project",
  settingsSubTab: "guide",
  fullStepModal: null,
  editEntryModal: null,
  translations: {},
  lastBackupReport: "",
  lastSyncMessage: "",
  canSendMessage: true,
  bootstrap: null,
};

let app: App;
let pollTimer: number | null = null;
let pollInFlight = false;
let toastTimer: number | null = null;

function applyThemeToDom(): void {
  document.documentElement.dataset.theme = state.uiTheme || "auto";
}

function showToast(msg: string): void {
  let el = document.getElementById("mh-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "mh-toast";
    el.className = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.display = "block";
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (el) el.style.display = "none";
  }, 2600);
}

async function callTool(name: string, args: Record<string, unknown>): Promise<any> {
  const mockFn = (window as any).__MH_MOCK_CALL__;
  if (typeof mockFn === "function") {
    return await mockFn(name, args);
  }
  const res = await app.callServerTool({ name, arguments: args });
  if (res.isError) {
    const errText = res.content?.map((c: any) => c.text || "").join(" ") || "Tool error";
    showToast(errText);
    return null;
  }
  return res.structuredContent || null;
}

function buildContextArgs(extra: Record<string, unknown> = {}): Record<string, unknown> {
  const follow = state.autoFollow && state.convStack.length === 0;
  return {
    followActive: follow,
    conversationId: follow
      ? undefined
      : state.pinnedConvId || state.bootstrap?.activeConvId || undefined,
    projectId: follow
      ? undefined
      : state.pinnedProjectId || state.bootstrap?.activeProject?.id || undefined,
    dailyDate: state.selectedDailyDate || undefined,
    ...extra,
  };
}

function buildMutationArgs(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    followActive: state.autoFollow && state.convStack.length === 0,
    conversationId:
      state.autoFollow && state.convStack.length === 0
        ? undefined
        : state.pinnedConvId || state.bootstrap?.activeConvId || undefined,
    projectId: state.pinnedProjectId || state.bootstrap?.activeProject?.id || undefined,
    ...extra,
  };
}

function applyBootstrapData(data: any, opts?: { resetSelection?: boolean }): void {
  if (!data) return;
  const prevConv = state.bootstrap?.activeConvId;
  const prevProj = state.bootstrap?.activeProject?.id;
  state.bootstrap = data;
  if (data.settings?.uiLang === "en" || data.settings?.uiLang === "zh") {
    state.uiLang = data.settings.uiLang;
  }
  if (
    data.settings?.uiTheme === "auto" ||
    data.settings?.uiTheme === "light" ||
    data.settings?.uiTheme === "dark"
  ) {
    state.uiTheme = data.settings.uiTheme;
    applyThemeToDom();
  }
  if (data.stateDigest) {
    state.lastStateDigest = String(data.stateDigest);
  }
  if (data.memories?.selectedDailyDate && !state.selectedDailyDate) {
    state.selectedDailyDate = data.memories.selectedDailyDate;
  }
  if (opts?.resetSelection || (prevConv && prevConv !== data.activeConvId)) {
    state.expandedTurns = {};
    state.selectedTraceItem = { kind: "init" };
    state.selectedSkillDir = null;
  }
  if (prevProj && prevProj !== data.activeProject?.id) {
    state.selectedKeyBranches = [];
    state.memoryPage = 1;
  }
}

async function refreshBootstrap(opts?: {
  projectId?: string;
  conversationId?: string;
  dailyDate?: string;
  followActive?: boolean;
  resetSelection?: boolean;
}): Promise<void> {
  const args = buildContextArgs({
    projectId: opts?.projectId,
    conversationId: opts?.conversationId,
    dailyDate: opts?.dailyDate ?? (state.selectedDailyDate || undefined),
    followActive: opts?.followActive ?? (state.autoFollow && state.convStack.length === 0),
  });
  const data = await callTool("app_bootstrap", args);
  if (data) {
    applyBootstrapData(data, { resetSelection: opts?.resetSelection });
    render();
  }
}

function isUserTypingInEditor(): boolean {
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  const id = active.id || "";
  if (
    id === "skill-file-editor" ||
    id === "rule-editor-content" ||
    id === "edit-entry-content" ||
    id === "create-skill-desc" ||
    id === "create-skill-body" ||
    id.startsWith("sug-text-")
  ) {
    return true;
  }
  return Boolean(state.editEntryModal || state.createSkillModal || state.ruleEditorModal);
}

async function runPollTick(): Promise<void> {
  if (pollInFlight || document.visibilityState === "hidden") return;
  pollInFlight = true;
  try {
    const mockFn = (window as any).__MH_MOCK_CALL__;
    const sc =
      typeof mockFn === "function"
        ? ((await mockFn("app_poll_state", buildContextArgs())) as Record<string, any> | null)
        : await (async () => {
            const res = await app.callServerTool({
              name: "app_poll_state",
              arguments: buildContextArgs(),
            });
            return res && !res.isError
              ? ((res.structuredContent || null) as Record<string, any> | null)
              : null;
          })();
    if (!sc) return;
    const digest = String(sc.stateDigest || "");
    const changed =
      digest !== state.lastStateDigest ||
      sc.activeConvId !== state.bootstrap?.activeConvId ||
      sc.activeProjectId !== state.bootstrap?.activeProject?.id;
    if (changed && !isUserTypingInEditor()) {
      await refreshBootstrap({ resetSelection: sc.activeConvId !== state.bootstrap?.activeConvId });
    }
  } catch {
    // Ignore transient polling failures
  } finally {
    pollInFlight = false;
  }
}

function startPolling(): void {
  if (pollTimer) window.clearInterval(pollTimer);
  pollTimer = window.setInterval(() => {
    void runPollTick();
  }, 1200);
}

async function translateByKey(tKey: string, overrideText?: string): Promise<void> {
  const existing = state.translations[tKey];
  if (existing?.text && !existing.error) {
    existing.showOriginal = !existing.showOriginal;
    render();
    return;
  }
  const sourceText = overrideText ?? getTranslationSource(tKey);
  if (!sourceText.trim()) {
    showToast("Content is empty");
    return;
  }
  state.translations[tKey] = { text: "", showOriginal: false, loading: true };
  render();

  const res = await callTool("app_translate_text", {
    text: sourceText,
    targetLang: "zh-CN",
  });
  if (res?.ok) {
    state.translations[tKey] = {
      text: String(res.translated || ""),
      showOriginal: false,
    };
  } else {
    state.translations[tKey] = {
      text: "",
      showOriginal: false,
      error: res?.error || "Translation failed; check your network connection",
    };
  }
  render();
}

function renderSessionPopover(bs: any): string {
  if (!state.sessionMenuOpen) return "";
  const sessions: any[] = bs?.recentSessions || [];
  const projects: any[] = bs?.projects || [];
  const activeCid = String(bs?.activeConvId || "");
  const activePid = String(bs?.activeProject?.id || "");

  return `
    <div class="session-popover">
      <div class="row" style="justify-content:space-between">
        <strong style="font-size:12px">Switch Session & Project</strong>
        <button class="btn xs ${state.autoFollow ? "primary" : ""}" data-act="toggle-auto-follow">
          ${icon(state.autoFollow ? "live" : "pin", 11)} ${state.autoFollow ? "Auto-Following" : "Resume Auto-Follow"}
        </button>
      </div>
      <div class="popover-section-label">Recent Main Sessions (click to pin)</div>
      <div class="popover-list">
        ${
          sessions.length > 0
            ? sessions
                .slice(0, 12)
                .map((s) => {
                  const isActive = s.conversationId === activeCid;
                  return `
                    <button class="popover-item ${isActive ? "active" : ""}" data-act="select-session" data-cid="${esc(s.conversationId)}" data-pid="${esc(s.projectId || "")}">
                      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(s.title || s.conversationId.slice(0, 8))}</span>
                      <span class="pill" style="font-size:10px">${esc(s.projectName || "Global")}</span>
                    </button>
                  `;
                })
                .join("")
            : `<div class="muted" style="padding:4px">No historical main sessions found</div>`
        }
      </div>
      ${
        projects.length > 0
          ? `<div class="popover-section-label">Switch Workspace Project Memory</div>
             <div class="popover-list" style="max-height:140px">
               ${projects
                 .slice(0, 10)
                 .map(
                   (p) => `
                   <button class="popover-item ${p.id === activePid ? "active" : ""}" data-act="select-project" data-pid="${esc(p.id)}">
                     <span>${esc(p.name)}</span>
                     <span class="muted mono" style="font-size:10px">${esc(p.path)}</span>
                   </button>
                 `,
                 )
                 .join("")}
             </div>`
          : ""
      }
    </div>
  `;
}

function renderModals(): string {
  if (state.fullStepModal) {
    const k = state.fullStepModal.cacheKey || "modal-full";
    setTranslationSource(k, state.fullStepModal.body);
    return `
      <div class="modal-backdrop" data-act="close-modal">
        <div class="modal-panel">
          <div class="card-header">
            <strong>${esc(state.fullStepModal.title)}</strong>
            <div class="row">
              ${hasEnglishContent(state.fullStepModal.body) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(k)}">${icon("translate", 12)} Translate</button>` : ""}
              <button class="btn sm" data-act="close-modal">Close</button>
            </div>
          </div>
          <div class="modal-body">
            <pre class="code-block" style="max-height:none">${esc(state.fullStepModal.body)}</pre>
            ${renderTranslationBlock(state, k)}
          </div>
        </div>
      </div>
    `;
  }

  if (state.editEntryModal) {
    return `
      <div class="modal-backdrop" data-act="close-edit-modal">
        <div class="modal-panel">
          <div class="card-header">
            <strong>Edit Memory Entry #${esc(state.editEntryModal.entryId)} (${esc(state.editEntryModal.track)})</strong>
            <button class="btn sm" data-act="close-edit-modal">Close</button>
          </div>
          <input class="input" id="edit-entry-summary" placeholder="One-line summary (optional)" value="${esc(state.editEntryModal.summary)}" />
          ${
            state.editEntryModal.track === "key"
              ? `<input class="input" id="edit-entry-branches" placeholder="Git branches (comma-separated; blank = all branches)" value="${esc(state.editEntryModal.branches)}" />`
              : ""
          }
          <textarea class="textarea" id="edit-entry-content" style="min-height:150px">${esc(state.editEntryModal.content)}</textarea>
          <div class="row" style="justify-content:flex-end">
            <button class="btn sm" data-act="close-edit-modal">Cancel</button>
            <button class="btn sm primary" data-act="edit-entry-save">Save Changes</button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.createSkillModal) {
    const m = state.createSkillModal;
    return `
      <div class="modal-backdrop" data-act="close-create-skill">
        <div class="modal-panel">
          <div class="card-header">
            <strong>${icon("skills", 15)} Create Standardized Antigravity Skill</strong>
            <button class="btn sm" data-act="close-create-skill">Close</button>
          </div>
          <div class="grid-2">
            <div>
              <div class="muted" style="margin-bottom:4px">Skill Name (lowercase kebab-case, e.g. api-retry)</div>
              <input class="input" style="width:100%" id="create-skill-name" placeholder="e.g. my-project-deploy" value="${esc(m.name)}" />
            </div>
            <div>
              <div class="muted" style="margin-bottom:4px">Scope</div>
              <select class="select" style="width:100%" id="create-skill-scope">
                <option value="project" ${m.scope === "project" ? "selected" : ""}>Project (.agents/skills)</option>
                <option value="global" ${m.scope === "global" ? "selected" : ""}>Global (~/.gemini/config/skills)</option>
              </select>
            </div>
          </div>
          <div>
            <div class="muted" style="margin-bottom:4px">Trigger Description (used by the model to decide when to load this skill)</div>
            <input class="input" style="width:100%" id="create-skill-desc" placeholder="Describe in one sentence when to trigger and what it solves..." value="${esc(m.description)}" />
          </div>
          <div>
            <div class="muted" style="margin-bottom:4px">Template</div>
            <select class="select" id="create-skill-template">
              <option value="workflow" ${m.template === "workflow" ? "selected" : ""}>Step-by-step Workflow Template</option>
              <option value="checklist" ${m.template === "checklist" ? "selected" : ""}>Review Checklist Template</option>
              <option value="blank" ${m.template === "blank" ? "selected" : ""}>Blank Instruction Body</option>
            </select>
          </div>
          <textarea class="textarea mono" id="create-skill-body" style="min-height:150px">${esc(m.body)}</textarea>
          <div class="row" style="justify-content:flex-end">
            <button class="btn sm" data-act="close-create-skill">Cancel</button>
            <button class="btn sm primary" data-act="create-skill-save">${icon("check", 12)} Create SKILL.md</button>
          </div>
        </div>
      </div>
    `;
  }

  if (state.ruleEditorModal) {
    const r = state.ruleEditorModal;
    return `
      <div class="modal-backdrop" data-act="close-rule-modal">
        <div class="modal-panel">
          <div class="card-header">
            <strong>${icon("rules", 15)} ${r.isNew ? "New Native Rule" : "Edit Native Rule"} (${r.scope === "project" ? "Project" : "Global"})</strong>
            <button class="btn sm" data-act="close-rule-modal">Close</button>
          </div>
          ${
            r.isNew
              ? `<input class="input" id="rule-editor-filename" placeholder="Rule filename (e.g. coding-conventions)" value="${esc(r.fileName)}" />`
              : `<div class="muted mono">${esc(r.targetPath || r.fileName)}</div>`
          }
          <textarea class="textarea mono" id="rule-editor-content" style="min-height:220px" placeholder="Write Markdown rule content (keep each file under 24KB)...">${esc(r.content)}</textarea>
          <div class="row" style="justify-content:flex-end">
            <button class="btn sm" data-act="close-rule-modal">Cancel</button>
            <button class="btn sm primary" data-act="rule-save">${icon("check", 12)} Save Rule File</button>
          </div>
        </div>
      </div>
    `;
  }

  return "";
}

function render(): void {
  const root = document.getElementById("root");
  if (!root) return;

  const activeEl = document.activeElement as HTMLElement | null;
  const activeId = activeEl?.id || "";
  const selStart =
    activeEl && "selectionStart" in activeEl
      ? (activeEl as HTMLInputElement).selectionStart
      : null;
  const selEnd =
    activeEl && "selectionEnd" in activeEl
      ? (activeEl as HTMLInputElement).selectionEnd
      : null;
  const prevWinY = window.scrollY;
  const prevDetailTop = document.querySelector(".trace-detail-col")?.scrollTop ?? 0;

  const bs = state.bootstrap;
  const proj = bs?.activeProject;
  const branch = bs?.currentBranch;
  const sessTitle =
    bs?.currentSessionTitle ||
    bs?.trajectory?.title ||
    (bs?.activeConvId ? String(bs.activeConvId).slice(0, 8) : "No session detected");
  const isRunning = Boolean(bs?.currentSessionRunning);
  const pendingMem = (bs?.suggestions || []).filter((s: any) => s.kind === "memory").length;
  const pendingSkills = (bs?.skills || []).filter((s: any) => s.scope === "pending").length;
  const dotCls = isRunning
    ? "running"
    : state.autoFollow
      ? "following"
      : "paused";

  const themeIco =
    state.uiTheme === "light" ? "sun" : state.uiTheme === "dark" ? "moon" : "monitor";
  const themeTitle =
    state.uiTheme === "light" ? "Light" : state.uiTheme === "dark" ? "Dark" : "Auto";

  const headerHtml = `
    <header class="topbar">
      <div class="topbar-row">
        <div class="brand-group">
          ${brandLogoSvg(24)}
          <span class="brand-name">Memory Harness</span>
          <span class="brand-ver">v${esc(bs?.version || "0.4.0")}</span>
        </div>

        <div class="session-switcher">
          <button class="session-pill-btn" data-act="toggle-session-menu" title="Follow or switch session & project">
            <span class="live-dot ${dotCls}"></span>
            <span class="session-pill-title">${esc(sessTitle)}</span>
            <span class="session-pill-proj">${esc(proj?.name || "Global")}${branch ? ` · ${esc(branch)}` : ""}</span>
            ${icon("chevron", 12)}
          </button>
          ${renderSessionPopover(bs)}
        </div>
        <div class="header-actions">
          <button class="btn icon-only" data-act="cycle-theme" title="Theme: ${themeTitle}">${icon(themeIco, 13)} <span style="font-size:11px">${themeTitle}</span></button>
          <button class="btn icon-only" data-act="refresh-all" title="Refresh">${icon("refresh", 13)}</button>
        </div>
      </div>

      <div class="tabs-bar">
        <button class="tab-btn ${state.activeTab === "trace" ? "active" : ""}" data-act="nav-tab" data-tab="trace">${tabBadgeIcon("trace")} Trace</button>
        <button class="tab-btn ${state.activeTab === "skills" ? "active" : ""}" data-act="nav-tab" data-tab="skills">${tabBadgeIcon("skills")} Skills ${pendingSkills > 0 ? `<span class="badge-count">${pendingSkills}</span>` : ""}</button>
        <button class="tab-btn ${state.activeTab === "memory" ? "active" : ""}" data-act="nav-tab" data-tab="memory">${tabBadgeIcon("memory")} Memory & Rules ${pendingMem > 0 ? `<span class="badge-count">${pendingMem}</span>` : ""}</button>
        <button class="tab-btn ${state.activeTab === "todos" ? "active" : ""}" data-act="nav-tab" data-tab="todos">${tabBadgeIcon("todos")} Todos</button>
        <button class="tab-btn ${state.activeTab === "settings" ? "active" : ""}" data-act="nav-tab" data-tab="settings">${tabBadgeIcon("settings")} Settings & Guide</button>
      </div>
    </header>
  `;

  let bodyHtml = "";
  if (state.activeTab === "trace") bodyHtml = renderTraceTab(state);
  else if (state.activeTab === "skills") bodyHtml = renderSkillsTab(state);
  else if (state.activeTab === "memory") bodyHtml = renderMemoryRulesTab(state);
  else if (state.activeTab === "todos") bodyHtml = renderTodosTab(state);
  else bodyHtml = renderSettingsTab(state);

  root.innerHTML = `<div class="app-shell">${headerHtml}<main class="main">${bodyHtml}</main></div>${renderModals()}`;

  window.scrollTo(0, prevWinY);
  const nextDetail = document.querySelector(".trace-detail-col");
  if (nextDetail) nextDetail.scrollTop = prevDetailTop;

  if (activeId) {
    const nextEl = document.getElementById(activeId) as HTMLInputElement | null;
    if (nextEl) {
      nextEl.focus({ preventScroll: true });
      if (selStart !== null && selEnd !== null && typeof nextEl.setSelectionRange === "function") {
        try {
          nextEl.setSelectionRange(selStart, selEnd);
        } catch {
          // Ignore for non-text inputs
        }
      }
    }
  }
}

function getSkillTemplateBody(tpl: string, name: string): string {
  if (tpl === "checklist") {
    return `# ${name || "Checklist Skill"}\n\n## Trigger\nRun this checklist when modifying core modules or preparing a commit.\n\n## Checklist\n1. Confirm no unrelated changes were introduced.\n2. Run local build and test commands and verify exit codes.\n3. Report actual verification results in the final reply.\n`;
  }
  if (tpl === "blank") {
    return `# ${name || "Skill Guide"}\n\nWrite detailed instructions and edge cases here.\n`;
  }
  return `# ${name || "Workflow Skill"}\n\n## Goal\nDescribe the core problem and scope this skill handles.\n\n## Steps\n1. Search and locate relevant files before scanning broadly.\n2. Apply the minimal verifiable change.\n3. Run tests to verify completion.\n`;
}

function attachListeners(): void {
  const root = document.getElementById("root");
  if (!root) return;

  root.addEventListener("change", async (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;

    if (target.id === "daily-date-select") {
      state.selectedDailyDate = (target as HTMLSelectElement).value;
      state.memoryPage = 1;
      await refreshBootstrap({ dailyDate: state.selectedDailyDate });
      return;
    }

    if (target.id === "skill-file-select" && state.selectedSkillDir) {
      const rel = (target as HTMLSelectElement).value;
      const res = await callTool("app_skill_action", {
        action: "read_file",
        dirPath: state.selectedSkillDir,
        relPath: rel,
      });
      if (res) {
        state.selectedSkillFileRel = rel;
        state.selectedSkillFileContent = String(res.content || "");
        render();
      }
      return;
    }

    if (target.id === "create-skill-template" && state.createSkillModal) {
      const tpl = (target as HTMLSelectElement).value as "blank" | "workflow" | "checklist";
      state.createSkillModal.template = tpl;
      state.createSkillModal.name =
        (document.getElementById("create-skill-name") as HTMLInputElement)?.value ||
        state.createSkillModal.name;
      state.createSkillModal.description =
        (document.getElementById("create-skill-desc") as HTMLInputElement)?.value ||
        state.createSkillModal.description;
      state.createSkillModal.body = getSkillTemplateBody(tpl, state.createSkillModal.name);
      render();
      return;
    }

    if (target.dataset.act === "todo-status") {
      const data = await callTool(
        "app_todo_action",
        buildMutationArgs({
          action: "update",
          id: target.dataset.id,
          status: (target as HTMLSelectElement).value,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
    }
  });

  root.addEventListener("input", (ev) => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    if (target.id === "trace-search-input") {
      state.traceSearch = (target as HTMLInputElement).value;
      render();
      return;
    }
    if (target.id === "skill-search-input") {
      state.skillSearch = (target as HTMLInputElement).value;
      render();
      return;
    }
    if (target.id === "mem-search-input") {
      state.memorySearch = (target as HTMLInputElement).value;
      state.memoryPage = 1;
      render();
    }
  });

  root.addEventListener("click", async (ev) => {
    const btn = (ev.target as HTMLElement | null)?.closest<HTMLElement>("[data-act]");
    if (!btn) {
      if (
        state.sessionMenuOpen &&
        !(ev.target as HTMLElement | null)?.closest(".session-switcher")
      ) {
        state.sessionMenuOpen = false;
        render();
      }
      return;
    }

    const act = btn.dataset.act || "";
    if (
      (act === "close-modal" ||
        act === "close-edit-modal" ||
        act === "close-create-skill" ||
        act === "close-rule-modal") &&
      btn.classList.contains("modal-backdrop") &&
      ev.target !== btn
    ) {
      return;
    }

    if (act === "toggle-session-menu") {
      state.sessionMenuOpen = !state.sessionMenuOpen;
      render();
      return;
    }

    if (act === "toggle-auto-follow") {
      state.autoFollow = true;
      state.pinnedConvId = null;
      state.pinnedProjectId = null;
      state.convStack = [];
      state.sessionMenuOpen = false;
      await refreshBootstrap({ followActive: true, resetSelection: true });
      showToast("Resumed auto-following current session");
      return;
    }

    if (act === "select-session" && btn.dataset.cid) {
      state.autoFollow = false;
      state.pinnedConvId = btn.dataset.cid;
      state.pinnedProjectId = btn.dataset.pid || null;
      state.convStack = [];
      state.sessionMenuOpen = false;
      await refreshBootstrap({
        followActive: false,
        conversationId: btn.dataset.cid,
        projectId: btn.dataset.pid || undefined,
        resetSelection: true,
      });
      return;
    }

    if (act === "select-project" && btn.dataset.pid) {
      state.autoFollow = false;
      state.pinnedConvId = null;
      state.pinnedProjectId = btn.dataset.pid;
      state.sessionMenuOpen = false;
      await refreshBootstrap({
        followActive: false,
        projectId: btn.dataset.pid,
        resetSelection: true,
      });
      return;
    }

    if (act === "cycle-theme") {
      const order: Array<"auto" | "light" | "dark"> = ["auto", "light", "dark"];
      const nextTheme = order[(order.indexOf(state.uiTheme) + 1) % order.length]!;
      state.uiTheme = nextTheme;
      applyThemeToDom();
      render();
      await callTool(
        "app_system_action",
        buildMutationArgs({ action: "update_settings", patch: { uiTheme: nextTheme } }),
      );
      showToast(`Theme switched to: ${nextTheme === "light" ? "Light" : nextTheme === "dark" ? "Dark" : "Auto"}`);
      return;
    }

    if (act === "refresh-all") {
      await refreshBootstrap();
      showToast("Refreshed");
      return;
    }

    if (act === "nav-tab") {
      state.activeTab = (btn.dataset.tab as UIState["activeTab"]) || "trace";
      state.sessionMenuOpen = false;
      render();
      return;
    }

    // --- Trace Inspector Actions ---
    if (act === "select-trace-init") {
      state.selectedTraceItem = { kind: "init" };
      render();
      return;
    }

    if (act === "inspector-sub") {
      state.inspectorSubTab = (btn.dataset.sub as UIState["inspectorSubTab"]) || "detail";
      render();
      return;
    }

    if (act === "toggle-turn") {
      const turnIdx = Number(btn.dataset.turn);
      const turns: any[] = state.bootstrap?.trajectory?.turns || [];
      const curDefault = turns.length > 0 && turns[turns.length - 1]?.turnIndex === turnIdx;
      const curOpen =
        state.expandedTurns[turnIdx] !== undefined ? state.expandedTurns[turnIdx] : curDefault;
      state.expandedTurns[turnIdx] = !curOpen;
      state.selectedTraceItem = { kind: "turn", turnIndex: turnIdx };
      render();
      return;
    }

    if (act === "trace-expand-all" || act === "trace-collapse-all") {
      const open = act === "trace-expand-all";
      const turns: any[] = state.bootstrap?.trajectory?.turns || [];
      for (const t of turns) state.expandedTurns[t.turnIndex] = open;
      render();
      return;
    }

    if (act === "select-trace-turn") {
      const turnIndex = Number(btn.dataset.turn);
      state.expandedTurns[turnIndex] = true;
      state.selectedTraceItem = { kind: "turn", turnIndex };
      render();
      return;
    }

    if (act === "select-trace-ctx") {
      const turnIndex = Number(btn.dataset.turn);
      const stepIndex = Number(btn.dataset.step);
      state.expandedTurns[turnIndex] = true;
      state.selectedTraceItem = { kind: "ctx", turnIndex, stepIndex };
      render();
      return;
    }

    if (act === "select-trace-model") {
      const turnIndex = Number(btn.dataset.turn);
      const stepIndex = Number(btn.dataset.step);
      state.expandedTurns[turnIndex] = true;
      state.selectedTraceItem = { kind: "model", turnIndex, stepIndex };
      render();
      return;
    }

    if (act === "select-trace-tool") {
      const turnIndex = Number(btn.dataset.turn);
      const stepIndex = Number(btn.dataset.step);
      const toolIdx = Number(btn.dataset.tidx || 0);
      state.expandedTurns[turnIndex] = true;
      state.selectedTraceItem = { kind: "tool", turnIndex, stepIndex, toolIdx };
      render();
      return;
    }

    if (act === "trace-nav-prev" || act === "trace-nav-next") {
      const traj = state.bootstrap?.trajectory;
      if (!traj) return;
      const nodes: Array<{ item: any }> = [{ item: { kind: "init" } }];
      for (const t of traj.turns || []) {
        nodes.push({ item: { kind: "turn", turnIndex: t.turnIndex } });
        const seen = new Map<number, number>();
        for (const e of t.events || []) {
          if (e.kind === "context") {
            nodes.push({ item: { kind: "ctx", turnIndex: t.turnIndex, stepIndex: e.stepIndex } });
          } else if (e.kind === "model") {
            nodes.push({ item: { kind: "model", turnIndex: t.turnIndex, stepIndex: e.stepIndex } });
          } else if (e.kind === "tool") {
            const i = seen.get(e.stepIndex) || 0;
            seen.set(e.stepIndex, i + 1);
            nodes.push({ item: { kind: "tool", turnIndex: t.turnIndex, stepIndex: e.stepIndex, toolIdx: i } });
          }
        }
      }
      const cur = state.selectedTraceItem || { kind: "init" };
      const idx = nodes.findIndex((n) => JSON.stringify(n.item) === JSON.stringify(cur));
      const nextIdx =
        act === "trace-nav-prev" ? Math.max(0, idx - 1) : Math.min(nodes.length - 1, idx + 1);
      const picked = nodes[nextIdx]?.item;
      if (picked) {
        if ("turnIndex" in picked) state.expandedTurns[picked.turnIndex] = true;
        state.selectedTraceItem = picked;
        render();
      }
      return;
    }

    if (act === "step-full") {
      const stepIndex = Number(btn.dataset.step);
      const curCid = state.bootstrap?.activeConvId || "";
      const data = await callTool("app_get_step_full", { conversationId: curCid, stepIndex });
      if (data?.found && data.row) {
        const parts: string[] = [];
        if (data.row.thinking) parts.push(`=== THINKING ===\n${data.row.thinking}`);
        if (data.row.content) parts.push(`=== CONTENT ===\n${data.row.content}`);
        if (data.row.tool_calls) {
          parts.push(`=== TOOL CALLS ===\n${JSON.stringify(data.row.tool_calls, null, 2)}`);
        }
        state.fullStepModal = {
          title: `Step #${stepIndex} Full Payload`,
          body: parts.join("\n\n") || "(empty)",
          cacheKey: `modal:${curCid}:${stepIndex}`,
        };
        render();
      } else {
        showToast("Step not found in transcript_full.jsonl");
      }
      return;
    }

    if (act === "close-modal") {
      state.fullStepModal = null;
      render();
      return;
    }

    if (act === "conv-drill" && btn.dataset.cid) {
      const curCid = state.bootstrap?.activeConvId;
      if (curCid) state.convStack.push(curCid);
      const data = await callTool("app_get_trajectory", {
        conversationId: btn.dataset.cid,
        followActive: false,
      });
      if (data && state.bootstrap) {
        state.bootstrap.activeConvId = data.activeConvId;
        state.bootstrap.trajectory = data.trajectory;
        state.selectedTraceItem = { kind: "init" };
        state.expandedTurns = {};
        render();
      }
      return;
    }

    if (act === "conv-back") {
      const prev = state.convStack.pop();
      await refreshBootstrap({
        followActive: state.autoFollow && state.convStack.length === 0,
        conversationId: prev || undefined,
        resetSelection: true,
      });
      return;
    }

    if (act === "toggle-bm") {
      const res = await callTool("app_bookmark", {
        action: "toggle",
        conversationId: state.bootstrap?.activeConvId,
        turnIndex: Number(btn.dataset.turn),
        stepIndex: Number(btn.dataset.step),
        title: btn.dataset.title,
        preview: btn.dataset.preview,
      });
      if (res && state.bootstrap?.trajectory) {
        state.bootstrap.trajectory.bookmarks = res.items;
        render();
      }
      return;
    }

    if (act === "bm-to-mem") {
      const res = await callTool("app_bookmark", {
        action: "to_memory",
        conversationId: state.bootstrap?.activeConvId,
        turnIndex: Number(btn.dataset.turn),
        stepIndex: Number(btn.dataset.step),
        title: btn.dataset.title,
        preview: btn.dataset.preview,
        target: "key",
        projectId: state.bootstrap?.activeProject?.id,
      });
      if (res && state.bootstrap) {
        state.bootstrap.suggestions = res.suggestions;
        render();
        showToast("Added to pending memory suggestions");
      }
      return;
    }

    if (act === "translate-item" && btn.dataset.tkey) {
      await translateByKey(btn.dataset.tkey);
      return;
    }

    if (act === "toggle-trans-orig" && btn.dataset.tkey) {
      const ent = state.translations[btn.dataset.tkey];
      if (ent) {
        ent.showOriginal = !ent.showOriginal;
        render();
      }
      return;
    }

    if (act === "translate-turn") {
      const turnIdx = Number(btn.dataset.turn);
      const traj = state.bootstrap?.trajectory;
      const curCid = state.bootstrap?.activeConvId || "";
      const turn = traj?.turns?.find((t: any) => t.turnIndex === turnIdx);
      if (turn) {
        for (const ps of turn.plannerSteps || []) {
          if (hasEnglishContent(ps.thinking)) {
            await translateByKey(`think:${curCid}:${ps.stepIndex}`, ps.thinking);
          }
        }
      }
      return;
    }

    if (act === "translate-skills-page") {
      const skills = (state.bootstrap?.skills || []).filter(
        (s: any) => s.scope !== "pending" && hasEnglishContent(s.description),
      );
      let count = 0;
      for (const s of skills.slice(0, 12)) {
        const k = `skill-desc:${s.scope}:${s.dirPath}`;
        if (!state.translations[k]?.text) {
          await translateByKey(k, s.description);
        } else {
          state.translations[k]!.showOriginal = false;
        }
        count++;
      }
      render();
      showToast(`Translated ${count} skill descriptions`);
      return;
    }

    // --- Skills Actions ---
    if (act === "skill-sub") {
      state.skillSubTab = (btn.dataset.sub as UIState["skillSubTab"]) || "dual";
      render();
      return;
    }

    if (act === "skill-open-create") {
      const scope = btn.dataset.scope === "global" ? "global" : "project";
      state.createSkillModal = {
        name: "",
        scope,
        description: "",
        template: "workflow",
        body: getSkillTemplateBody("workflow", "my-skill"),
      };
      render();
      return;
    }

    if (act === "close-create-skill") {
      state.createSkillModal = null;
      render();
      return;
    }

    if (act === "create-skill-save") {
      const name = (document.getElementById("create-skill-name") as HTMLInputElement)?.value.trim() || "";
      const scope =
        (document.getElementById("create-skill-scope") as HTMLSelectElement)?.value === "global"
          ? "global"
          : "project";
      const description =
        (document.getElementById("create-skill-desc") as HTMLInputElement)?.value.trim() || "";
      const body =
        (document.getElementById("create-skill-body") as HTMLTextAreaElement)?.value || "";
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({ action: "create_direct", name, scope, description, body }),
      );
      if (data) {
        state.createSkillModal = null;
        if (data.createdSkillDir) {
          state.selectedSkillDir = data.createdSkillDir;
          state.selectedSkillName = name;
          state.selectedSkillScope = scope;
          state.selectedSkillFiles = ["SKILL.md"];
          state.selectedSkillFileRel = "SKILL.md";
          state.selectedSkillFileContent = body;
        }
        applyBootstrapData(data);
        render();
        showToast("Skill created and enabled");
      }
      return;
    }

    if (act === "skill-inspect" && btn.dataset.dir) {
      const filesRes = await callTool("app_skill_action", {
        action: "list_files",
        dirPath: btn.dataset.dir,
      });
      const contentRes = await callTool("app_skill_action", {
        action: "read_file",
        dirPath: btn.dataset.dir,
        relPath: "SKILL.md",
      });
      if (filesRes && contentRes) {
        state.selectedSkillDir = btn.dataset.dir;
        state.selectedSkillName = btn.dataset.name || "Skill";
        state.selectedSkillScope = btn.dataset.scope || "project";
        state.selectedSkillFiles = filesRes.files || ["SKILL.md"];
        state.selectedSkillFileRel = "SKILL.md";
        state.selectedSkillFileContent = String(contentRes.content || "");
        render();
      }
      return;
    }

    if (act === "skill-add-subfile" && state.selectedSkillDir) {
      const relPath =
        (document.getElementById("skill-new-subfile-name") as HTMLInputElement)?.value.trim() || "";
      if (!relPath) return showToast("Enter subfile relative path, e.g. scripts/check.py");
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "manage_subfile",
          subAction: "write",
          dirPath: state.selectedSkillDir,
          relPath,
          content: `# ${relPath}\n`,
        }),
      );
      if (data) {
        state.selectedSkillFiles = data.files || state.selectedSkillFiles;
        state.selectedSkillFileRel = relPath;
        state.selectedSkillFileContent = `# ${relPath}\n`;
        applyBootstrapData(data);
        render();
        showToast(`Created subfile ${relPath}`);
      }
      return;
    }

    if (act === "skill-del-subfile" && state.selectedSkillDir) {
      const relPath = state.selectedSkillFileRel;
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "manage_subfile",
          subAction: "delete",
          dirPath: state.selectedSkillDir,
          relPath,
        }),
      );
      if (data) {
        state.selectedSkillFiles = data.files || ["SKILL.md"];
        state.selectedSkillFileRel = "SKILL.md";
        const readRes = await callTool("app_skill_action", {
          action: "read_file",
          dirPath: state.selectedSkillDir,
          relPath: "SKILL.md",
        });
        state.selectedSkillFileContent = String(readRes?.content || "");
        applyBootstrapData(data);
        render();
        showToast(`Deleted ${relPath}`);
      }
      return;
    }

    if (act === "skill-save-file" && state.selectedSkillDir) {
      const content =
        (document.getElementById("skill-file-editor") as HTMLTextAreaElement)?.value || "";
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "write_file",
          dirPath: state.selectedSkillDir,
          relPath: state.selectedSkillFileRel,
          content,
        }),
      );
      if (data) {
        state.selectedSkillFileContent = content;
        applyBootstrapData(data);
        render();
        showToast("Skill file saved");
      }
      return;
    }

    if (act === "skill-close-editor") {
      state.selectedSkillDir = null;
      render();
      return;
    }

    if (act === "skill-toggle") {
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "toggle",
          name: btn.dataset.name,
          scope: btn.dataset.scope,
          enable: btn.dataset.enable === "1",
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "skill-migrate") {
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "migrate",
          name: btn.dataset.name,
          fromScope: btn.dataset.from,
          move: btn.dataset.move === "1",
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Skill scope migrated");
      }
      return;
    }

    if (act === "skill-delete") {
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "delete_skill",
          name: btn.dataset.name,
          scope: btn.dataset.scope,
        }),
      );
      if (data) {
        if (state.selectedSkillName === btn.dataset.name && state.selectedSkillScope === btn.dataset.scope) {
          state.selectedSkillDir = null;
        }
        applyBootstrapData(data);
        render();
        showToast("Skill deleted");
      }
      return;
    }

    if (act === "skill-fork") {
      const targetScope = btn.dataset.target === "global" ? "global" : "project";
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "fork_to_scope",
          name: btn.dataset.name,
          dirPath: btn.dataset.dir,
          targetScope,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        state.skillSubTab = "dual";
        render();
        showToast(targetScope === "global" ? "Forked to global skills" : "Forked to project .agents/skills");
      }
      return;
    }

    if (act === "skill-approve") {
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({
          action: "approve",
          name: btn.dataset.name,
          targetScope: btn.dataset.scope,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Skill approved");
      }
      return;
    }

    if (act === "skill-reject") {
      const data = await callTool(
        "app_skill_action",
        buildMutationArgs({ action: "reject", name: btn.dataset.name }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "distill-skill-prompt") {
      await app.sendMessage({
        role: "user",
        content: [
          {
            type: "text",
            text: 'Review the workflow we just used to solve this issue and distill a reusable skill via `skill_manage(action="create")` (use targetScope="project" if repo-specific, or targetScope="global" if general-purpose).',
          },
        ],
      });
      showToast("Sent skill distillation prompt to chat");
      return;
    }

    // --- Memory & Rules Actions ---
    if (act === "mem-sub") {
      state.memorySubTab = (btn.dataset.sub as UIState["memorySubTab"]) || "suggestions";
      state.memoryPage = 1;
      render();
      return;
    }

    if (act === "mem-view-mode") {
      state.memoryViewMode = btn.dataset.mode === "raw" ? "raw" : "pretty";
      render();
      return;
    }

    if (act === "mem-page" && btn.dataset.page) {
      state.memoryPage = Number(btn.dataset.page) || 1;
      render();
      return;
    }

    if (act === "toggle-key-branch") {
      const b = btn.dataset.branch || "";
      if (!b) state.selectedKeyBranches = [];
      else if (state.selectedKeyBranches.includes(b)) {
        state.selectedKeyBranches = state.selectedKeyBranches.filter((x) => x !== b);
      } else {
        state.selectedKeyBranches = [...state.selectedKeyBranches, b];
      }
      render();
      return;
    }

    if (act === "sug-scope-filter") {
      state.sugScopeFilter = (btn.dataset.scope as UIState["sugScopeFilter"]) || "relevant";
      render();
      return;
    }

    if ((act === "sug-approve" || act === "sug-approve-rule") && btn.dataset.id) {
      const id = btn.dataset.id;
      const textEl = document.getElementById(`sug-text-${id}`) as HTMLTextAreaElement | null;
      const tgtEl = document.getElementById(`sug-target-${id}`) as HTMLSelectElement | null;
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({
          action: "approve",
          id,
          content: textEl?.value,
          target: tgtEl?.value,
          exportAsNativeRule: act === "sug-approve-rule" ? btn.dataset.scope : undefined,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast(act === "sug-approve-rule" ? "Saved directly as native rule file" : "Approved and saved to memory");
      }
      return;
    }

    if (act === "sug-archive" && btn.dataset.id) {
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "archive_sug", id: btn.dataset.id }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "sug-reject" && btn.dataset.id) {
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "reject", id: btn.dataset.id }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "sug-batch-approve" || act === "sug-batch-reject") {
      const projId = state.bootstrap?.activeProject?.id || "";
      const ids = (state.bootstrap?.suggestions || [])
        .filter((s: any) => s.kind === "memory")
        .filter((s: any) => {
          if (state.sugScopeFilter === "project") {
            return s.target === "key" && (!s.projectId || s.projectId === projId);
          }
          if (state.sugScopeFilter === "global") return s.target === "memory" || s.target === "user";
          if (state.sugScopeFilter === "other") {
            return Boolean(s.projectId && s.projectId !== projId && s.target === "key");
          }
          return s.target === "memory" || s.target === "user" || !s.projectId || s.projectId === projId;
        })
        .map((s: any) => s.id);
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({
          action: act === "sug-batch-approve" ? "batch_approve" : "batch_reject",
          ids,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "log-to-key") {
      const branches = btn.dataset.branches
        ? btn.dataset.branches.split(",").map((s) => s.trim()).filter(Boolean)
        : null;
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({
          action: "promote_log_to_key",
          content: btn.dataset.content || "",
          branches,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Distilled into KEY.md");
      }
      return;
    }

    if (act === "add-entry") {
      const track = btn.dataset.track || "key";
      const content =
        (document.getElementById(`add-${track}-content`) as HTMLInputElement)?.value.trim() || "";
      if (!content) return showToast("Enter content");
      const summary =
        (document.getElementById(`add-${track}-summary`) as HTMLInputElement)?.value.trim() || "";
      const branches =
        track === "key" && state.selectedKeyBranches.length > 0
          ? state.selectedKeyBranches
          : null;
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "add_entry", track, content, summary: summary || undefined, branches }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Memory entry saved");
      }
      return;
    }

    if (act === "edit-entry-open") {
      state.editEntryModal = {
        track: btn.dataset.track || "key",
        entryId: btn.dataset.id || "",
        content: btn.dataset.content || "",
        summary: btn.dataset.summary || "",
        branches: btn.dataset.branches || "",
      };
      render();
      return;
    }

    if (act === "close-edit-modal") {
      state.editEntryModal = null;
      render();
      return;
    }

    if (act === "edit-entry-save" && state.editEntryModal) {
      const content =
        (document.getElementById("edit-entry-content") as HTMLTextAreaElement)?.value || "";
      const summary =
        (document.getElementById("edit-entry-summary") as HTMLInputElement)?.value || "";
      const brRaw =
        (document.getElementById("edit-entry-branches") as HTMLInputElement)?.value || "";
      const branches =
        state.editEntryModal.track === "key"
          ? brRaw.trim()
            ? brRaw.split(",").map((s) => s.trim()).filter(Boolean)
            : null
          : undefined;
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({
          action: "update_entry",
          track: state.editEntryModal.track,
          entryId: state.editEntryModal.entryId,
          content,
          summary: summary.trim() || null,
          branches,
        }),
      );
      if (data) {
        state.editEntryModal = null;
        applyBootstrapData(data);
        render();
        showToast("Changes saved");
      }
      return;
    }

    if (act === "delete-entry") {
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "delete_entry", track: btn.dataset.track, entryId: btn.dataset.id }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "move-archive") {
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "move_archive", track: btn.dataset.track, entryId: btn.dataset.id }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "mem-promote-demote" && btn.dataset.id) {
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "promote_demote", fromTrack: btn.dataset.from, entryId: btn.dataset.id }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast(btn.dataset.from === "key" ? "Promoted to global MEMORY.md" : "Moved to project KEY.md");
      }
      return;
    }

    if (act === "toggle-proj-storage") {
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "switch_storage", storageMode: btn.dataset.mode }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Switched project storage mode");
      }
      return;
    }

    if (act === "git-sync") {
      const remoteUrl =
        (document.getElementById("sync-remote-url") as HTMLInputElement)?.value || "";
      const data = await callTool(
        "app_memory_action",
        buildMutationArgs({ action: "git_sync", push: btn.dataset.push === "1", remoteUrl }),
      );
      if (data) {
        state.lastSyncMessage = data.syncResult?.message || "Done";
        applyBootstrapData(data);
        render();
      }
      return;
    }

    // --- Native Rules Bridge ---
    if (act === "rule-open-editor") {
      const scope = btn.dataset.scope === "global" ? "global" : "project";
      const targetPath = btn.dataset.path || "";
      const rulesObj = state.bootstrap?.nativeRules || {};
      const list = scope === "global" ? rulesObj.globalRules || [] : rulesObj.projectRules || [];
      const found = targetPath ? list.find((r: any) => r.filePath === targetPath) : null;
      state.ruleEditorModal = {
        targetPath: found ? found.filePath : undefined,
        scope,
        fileName: found ? found.name : "",
        content: found ? found.content : "# Rule Guide\n\nWrite Antigravity native rule content here.\n",
        isNew: !found,
      };
      render();
      return;
    }

    if (act === "close-rule-modal") {
      state.ruleEditorModal = null;
      render();
      return;
    }

    if (act === "rule-save" && state.ruleEditorModal) {
      const fileName =
        (document.getElementById("rule-editor-filename") as HTMLInputElement)?.value.trim() ||
        state.ruleEditorModal.fileName;
      const content =
        (document.getElementById("rule-editor-content") as HTMLTextAreaElement)?.value || "";
      const data = await callTool(
        "app_rules_action",
        buildMutationArgs({
          action: "save_rule",
          scope: state.ruleEditorModal.scope,
          fileName: fileName || undefined,
          targetPath: state.ruleEditorModal.targetPath,
          content,
        }),
      );
      if (data) {
        state.ruleEditorModal = null;
        applyBootstrapData(data);
        render();
        showToast("Native rule saved");
      }
      return;
    }

    if (act === "rule-delete") {
      const data = await callTool(
        "app_rules_action",
        buildMutationArgs({
          action: "delete_rule",
          scope: btn.dataset.scope,
          filePath: btn.dataset.path,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Rule file deleted");
      }
      return;
    }

    if (act === "rule-migrate") {
      const data = await callTool(
        "app_rules_action",
        buildMutationArgs({
          action: "migrate_rule",
          filePath: btn.dataset.path,
          fromScope: btn.dataset.from,
          move: false,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Copied to target rules directory");
      }
      return;
    }

    if (act === "rule-export-mem") {
      const data = await callTool(
        "app_rules_action",
        buildMutationArgs({
          action: "export_memory_to_rule",
          track: btn.dataset.track,
          entryId: btn.dataset.id,
          targetScope: btn.dataset.scope,
          ruleSlug: btn.dataset.slug,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Exported as native .md rule file");
      }
      return;
    }

    if (act === "rule-import-mem") {
      const data = await callTool(
        "app_rules_action",
        buildMutationArgs({
          action: "import_rule_to_memory",
          filePath: btn.dataset.path,
          targetTrack: btn.dataset.track,
          removeRuleFile: false,
        }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Imported into clean memory file");
      }
      return;
    }

    // --- Todos Actions ---
    if (act === "todo-view") {
      state.todoView = (btn.dataset.view as UIState["todoView"]) || "quadrant";
      render();
      return;
    }

    if (act === "todo-track") {
      state.todoTrack = (btn.dataset.track as UIState["todoTrack"]) || "project";
      render();
      return;
    }

    if (act === "todo-add") {
      const text =
        (document.getElementById("todo-add-text") as HTMLInputElement)?.value.trim() || "";
      if (!text) return showToast("Enter todo text");
      const quadrant =
        (document.getElementById("todo-add-quad") as HTMLSelectElement)?.value || "q2";
      const due = (document.getElementById("todo-add-due") as HTMLInputElement)?.value || "";
      const track = state.todoTrack === "archive" ? "project" : state.todoTrack;
      const data = await callTool(
        "app_todo_action",
        buildMutationArgs({ action: "add", track, text, quadrant, due }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    if (act === "todo-del") {
      const data = await callTool(
        "app_todo_action",
        buildMutationArgs({ action: "remove", id: btn.dataset.id }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
      }
      return;
    }

    // --- Settings & Guide Actions ---
    if (act === "settings-sub") {
      state.settingsSubTab = (btn.dataset.sub as UIState["settingsSubTab"]) || "guide";
      render();
      return;
    }

    if (act === "save-settings") {
      const uiLangVal = (document.getElementById("cfg-ui-lang") as HTMLSelectElement)?.value;
      const uiThemeVal = (document.getElementById("cfg-ui-theme") as HTMLSelectElement)?.value;
      const uiTheme =
        uiThemeVal === "light" || uiThemeVal === "dark" ? uiThemeVal : "auto";
      const patch = {
        autoJournalEnabled: (document.getElementById("cfg-auto-journal") as HTMLInputElement)?.checked,
        injectRecentProjectLog: (document.getElementById("cfg-inject-log") as HTMLInputElement)?.checked,
        keyBranchFilter: (document.getElementById("cfg-branch-filter") as HTMLInputElement)?.checked,
        reviewEnabled: (document.getElementById("cfg-review-enabled") as HTMLInputElement)?.checked,
        directWriteMemory: (document.getElementById("cfg-direct-write") as HTMLInputElement)?.checked,
        reviewInterval: Number((document.getElementById("cfg-review-interval") as HTMLInputElement)?.value || 10),
        snapshotMaxBytes: Number((document.getElementById("cfg-snapshot-bytes") as HTMLInputElement)?.value || 5500),
        inlineBadgeMode: (document.getElementById("cfg-badge-mode") as HTMLSelectElement)?.value || "event",
        uiLang: uiLangVal === "en" ? "en" : "zh",
        uiTheme,
        translationEndpoint: (document.getElementById("cfg-trans-endpoint") as HTMLInputElement)?.value.trim() || "",
        translationModel: (document.getElementById("cfg-trans-model") as HTMLInputElement)?.value.trim() || "",
        translationApiKey: (document.getElementById("cfg-trans-apikey") as HTMLInputElement)?.value.trim() || "",
      };
      state.uiTheme = uiTheme;
      applyThemeToDom();
      const data = await callTool(
        "app_system_action",
        buildMutationArgs({ action: "update_settings", patch }),
      );
      if (data) {
        applyBootstrapData(data);
        render();
        showToast("Settings saved and applied");
      }
      return;
    }

    if (act === "export-backup") {
      const outputPath =
        (document.getElementById("backup-export-path") as HTMLInputElement)?.value.trim() ||
        undefined;
      const data = await callTool(
        "app_system_action",
        buildMutationArgs({ action: "export_backup", outputPath }),
      );
      if (data) {
        state.lastBackupReport = data.backupReport?.message || "Export complete";
        applyBootstrapData(data);
        render();
        showToast("Backup exported");
      }
      return;
    }

    if (act === "import-backup") {
      const sourcePath =
        (document.getElementById("backup-import-path") as HTMLInputElement)?.value.trim() || "";
      if (!sourcePath) return showToast("Enter backup file or directory path");
      const data = await callTool(
        "app_system_action",
        buildMutationArgs({ action: "import_backup", sourcePath }),
      );
      if (data) {
        state.lastBackupReport = data.importReport?.message || "Import complete";
        applyBootstrapData(data);
        render();
        showToast("Backup imported and merged");
      }
      return;
    }

    if (act === "copy-prompt-chip" && btn.dataset.text) {
      try {
        await navigator.clipboard.writeText(btn.dataset.text);
        showToast("Copied to clipboard");
      } catch {
        showToast(btn.dataset.text);
      }
      return;
    }

    if (act === "send-prompt-chip" && btn.dataset.text) {
      await app.sendMessage({ role: "user", content: [{ type: "text", text: btn.dataset.text }] });
      showToast("Prompt sent to conversation");
      return;
    }

    if (act === "open-file" && btn.dataset.path) {
      const norm = btn.dataset.path.replace(/\\/g, "/");
      const uri = norm.startsWith("/") ? `file://${norm}` : `file:///${norm}`;
      try {
        await app.request({
          method: "com.google.antigravity/toggle-aux-pane",
          params: { tabType: "fileView", uri },
        });
      } catch {
        showToast("Current host window does not support opening files in side pane");
      }
    }
  });
}

async function init(): Promise<void> {
  app = new App({ name: "Memory Harness", version: "0.4.0" }, {});

  app.onhostcontextchanged = (ctx) => {
    if (ctx.theme && state.uiTheme === "auto") {
      applyDocumentTheme(ctx.theme);
    }
    if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  };

  app.ontoolresult = (result) => {
    const sc = result?.structuredContent as Record<string, any> | undefined;
    if (!sc) return;
    const tab = sc.initialTab as string | undefined;
    if (
      tab === "trace" ||
      tab === "skills" ||
      tab === "memory" ||
      tab === "todos" ||
      tab === "settings"
    ) {
      state.activeTab = tab;
    }
    if (typeof sc.activeConvId === "string" && sc.activeConvId) {
      void refreshBootstrap({
        followActive: state.autoFollow,
        conversationId: state.autoFollow ? undefined : sc.activeConvId,
        projectId: sc.activeProjectId,
      });
    }
  };

  if (typeof (window as any).__MH_MOCK_CALL__ !== "function") {
    try {
      await app.connect();
      const ctx = app.getHostContext();
      if (ctx?.theme && state.uiTheme === "auto") {
        applyDocumentTheme(ctx.theme);
      }
      if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
      const caps = app.getHostCapabilities();
      state.canSendMessage = caps?.message !== false;
    } catch {
      // Allow standalone preview rendering when mounted outside live MCP host
    }
  }

  applyThemeToDom();
  attachListeners();

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && state.autoFollow) {
      void runPollTick();
    }
  });
  window.addEventListener("focus", () => {
    if (state.autoFollow) {
      void runPollTick();
    }
  });

  startPolling();
  await refreshBootstrap({ followActive: true, resetSelection: true });
}

void init();
