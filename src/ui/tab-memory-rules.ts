import {
  type NativeRuleItem,
  type NativeRulesInspection,
  type UIMemoryEntry,
  type UISuggestion,
  type UIState,
  esc,
  fmtBytes,
  fmtTok,
  renderTranslationBlock,
  setTranslationSource,
} from "./helpers";
import { hasEnglishContent } from "./i18n";
import { icon } from "./icons";

const PAGE_SIZE = 20;

function renderEntryCard(
  state: UIState,
  track: "key" | "memory" | "user" | "project" | "daily" | "key-archive" | "memory-archive" | "user-archive",
  e: UIMemoryEntry,
): string {
  const readonly = track.endsWith("-archive");
  const branchPills = (e.branches || [])
    .map((b) => `<span class="pill emerald">${icon("branch", 10)} ${esc(b)}</span>`)
    .join("");
  const canPromoteToGlobal = track === "key";
  const canDemoteToProject = track === "memory";
  const canExportRule = track === "key" || track === "memory" || track === "user";
  const tKey = `mem-entry:${track}:${e.id}`;
  setTranslationSource(tKey, e.body);

  return `
    <div class="card">
      <div class="card-header">
        <div class="row">
          <span class="pill mono">${esc(e.id)}</span>
          ${e.date ? `<span class="muted">${esc(e.date)}</span>` : ""}
          ${branchPills}
          ${e.summary ? `<strong>${esc(e.summary)}</strong>` : ""}
        </div>
        <div class="row">
          ${hasEnglishContent(e.body) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(tKey)}">${icon("translate", 11)} Translate</button>` : ""}
          ${track === "project" ? `<button class="btn xs primary" data-act="log-to-key" data-content="${esc(e.body)}" data-branches="${esc((e.gitBranches || []).join(","))}" title="Distill into a durable KEY rule">${icon("promote", 11)} Distill to KEY.md</button>` : ""}
          ${canPromoteToGlobal ? `<button class="btn xs" data-act="mem-promote-demote" data-from="key" data-id="${esc(e.id)}">${icon("promote", 11)} Promote to Global</button>` : ""}
          ${canDemoteToProject ? `<button class="btn xs" data-act="mem-promote-demote" data-from="memory" data-id="${esc(e.id)}">${icon("demote", 11)} Move to Project</button>` : ""}
          ${
            canExportRule
              ? `<button class="btn xs" data-act="rule-export-mem" data-track="${esc(track)}" data-id="${esc(e.id)}" data-scope="${track === "key" ? "project" : "global"}" data-slug="${esc(e.summary || e.id)}" title="Export as native Antigravity .md rule file">${icon("rules", 11)} Export as Rule</button>`
              : ""
          }
          ${
            !readonly && (track === "key" || track === "memory" || track === "user")
              ? `<button class="btn xs" data-act="edit-entry-open" data-track="${esc(track)}" data-id="${esc(e.id)}" data-summary="${esc(e.summary || "")}" data-branches="${esc((e.branches || []).join(","))}" data-content="${esc(e.body)}">${icon("edit", 11)} Edit</button>
                 <button class="btn xs" data-act="move-archive" data-track="${esc(track)}" data-id="${esc(e.id)}">Archive</button>`
              : ""
          }
          <button class="btn xs danger" data-act="delete-entry" data-track="${esc(track)}" data-id="${esc(e.id)}">${icon("trash", 11)}</button>
        </div>
      </div>
      <div class="reply-prose" style="padding:7px 9px">${esc(e.body)}</div>
      ${renderTranslationBlock(state, tKey, true)}
    </div>
  `;
}

function renderPagedList(
  state: UIState,
  track: "key" | "memory" | "user" | "project" | "daily" | "key-archive" | "memory-archive" | "user-archive",
  items: UIMemoryEntry[],
): string {
  const q = state.memorySearch.trim().toLowerCase();
  const filtered = q
    ? items.filter(
        (e) =>
          e.body.toLowerCase().includes(q) ||
          (e.summary || "").toLowerCase().includes(q) ||
          e.id.toLowerCase().includes(q),
      )
    : items;

  const total = filtered.length;
  const maxPage = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const page = Math.min(Math.max(1, state.memoryPage), maxPage);
  const slice = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const pager =
    maxPage > 1
      ? `<div class="row" style="justify-content:center;padding:4px">
           <button class="btn xs" data-act="mem-page" data-page="${Math.max(1, page - 1)}">‹ Prev</button>
           <span class="muted">Page ${page} / ${maxPage} (${total} total)</span>
           <button class="btn xs" data-act="mem-page" data-page="${Math.min(maxPage, page + 1)}">Next ›</button>
         </div>`
      : `<div class="muted" style="font-size:11px">${total} total entries</div>`;

  return `
    ${slice.length > 0 ? slice.map((e) => renderEntryCard(state, track, e)).join("") : `<div class="empty-state">No matching entries</div>`}
    ${pager}
  `;
}

function renderRuleCard(state: UIState, r: NativeRuleItem): string {
  const rKey = `rule-item:${r.id}`;
  setTranslationSource(rKey, r.content);
  const scopePill =
    r.scope === "project"
      ? `<span class="pill emerald">Project Workspace</span>`
      : r.scope === "global"
        ? `<span class="pill accent">Global Rule</span>`
        : `<span class="pill indigo">${esc(r.pluginName || "Plugin Rule")}</span>`;
  return `
    <div class="skill-row">
      <div class="row" style="justify-content:space-between">
        <div class="row">
          ${scopePill}
          <strong class="mono" style="font-size:12px">${esc(r.relPath)}</strong>
          ${r.overFileCap ? `<span class="pill rose">Exceeds 24KB cap</span>` : ""}
        </div>
        <span class="muted mono" style="font-size:11px">${fmtBytes(r.sizeBytes)} · ~${fmtTok(r.estimatedTokens)} tok</span>
      </div>
      <div class="muted" style="font-size:11.5px;white-space:pre-wrap;word-break:break-word">${esc(r.preview)}</div>
      <div class="row" style="gap:4px">
        ${hasEnglishContent(r.content) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(rKey)}">${icon("translate", 11)} Translate</button>` : ""}
        ${
          r.editable
            ? `<button class="btn xs" data-act="rule-open-editor" data-scope="${esc(r.scope)}" data-path="${esc(r.filePath)}" data-name="${esc(r.name)}">${icon("edit", 11)} Edit</button>`
            : ""
        }
        ${
          r.kind === "rules_dir"
            ? `<button class="btn xs" data-act="rule-migrate" data-path="${esc(r.filePath)}" data-from="${esc(r.scope)}">${r.scope === "project" ? "↗ Copy to Global" : "↙ Copy to Project"}</button>`
            : ""
        }
        ${
          r.scope !== "plugin"
            ? `<button class="btn xs" data-act="rule-import-mem" data-path="${esc(r.filePath)}" data-track="${r.scope === "project" ? "key" : "memory"}">Import to ${r.scope === "project" ? "KEY.md" : "MEMORY.md"}</button>`
            : ""
        }
        ${
          r.deletable
            ? `<button class="btn xs danger" data-act="rule-delete" data-scope="${esc(r.scope)}" data-path="${esc(r.filePath)}">${icon("trash", 11)}</button>`
            : ""
        }
      </div>
      ${renderTranslationBlock(state, rKey, true)}
    </div>
  `;
}

export function renderMemoryRulesTab(state: UIState): string {
  const bs = state.bootstrap;
  if (!bs) return `<div class="empty-state">Loading...</div>`;

  const proj = bs.activeProject;
  const mem = bs.memories || {};
  const nativeRules: NativeRulesInspection | null = bs.nativeRules || null;
  const suggestions: UISuggestion[] = (bs.suggestions || []).filter((s: UISuggestion) => s.kind === "memory");
  const curProjId = proj?.id || "";

  const isStorageWorkspace = proj?.storageMode === "workspace";
  const nextStorage = isStorageWorkspace ? "central" : "workspace";

  let bodyHtml = "";
  if (state.memorySubTab === "suggestions") {
    const filteredSugs = suggestions.filter((s) => {
      if (state.sugScopeFilter === "project") return s.target === "key" && (!s.projectId || s.projectId === curProjId);
      if (state.sugScopeFilter === "global") return s.target === "memory" || s.target === "user";
      if (state.sugScopeFilter === "other") return Boolean(s.projectId && s.projectId !== curProjId && s.target === "key");
      return s.target === "memory" || s.target === "user" || !s.projectId || s.projectId === curProjId;
    });

    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <div class="row">
            <button class="branch-chip ${state.sugScopeFilter === "relevant" ? "active" : ""}" data-act="sug-scope-filter" data-scope="relevant">Relevant (${suggestions.filter((s) => s.target === "memory" || s.target === "user" || !s.projectId || s.projectId === curProjId).length})</button>
            <button class="branch-chip ${state.sugScopeFilter === "project" ? "active" : ""}" data-act="sug-scope-filter" data-scope="project">This Repo KEY Only</button>
            <button class="branch-chip ${state.sugScopeFilter === "global" ? "active" : ""}" data-act="sug-scope-filter" data-scope="global">Global</button>
            <button class="branch-chip ${state.sugScopeFilter === "other" ? "active" : ""}" data-act="sug-scope-filter" data-scope="other">Other Projects</button>
          </div>
          ${
            filteredSugs.length > 0
              ? `<div class="row">
                  <button class="btn xs success" data-act="sug-batch-approve">Approve All (${filteredSugs.length})</button>
                  <button class="btn xs danger" data-act="sug-batch-reject">Reject All</button>
                </div>`
              : ""
          }
        </div>
        <div class="muted">AI proposals enter quarantine here first; once approved, they write to clean memory (zero git status noise) or export directly to native <code>.agents/rules/*.md</code>.</div>
      </div>
      ${
        filteredSugs.length > 0
          ? filteredSugs
              .map(
                (s) => `
          <div class="card">
            <div class="card-header">
              <div class="row">
                <span class="pill accent">${esc(s.target)}</span>
                ${s.projectName ? `<span class="pill emerald">${esc(s.projectName)}</span>` : `<span class="pill">Global</span>`}
                <span class="muted">Count ×${s.count}</span>
              </div>
              <div class="row">
                <select class="select" id="sug-target-${esc(s.id)}">
                  <option value="key" ${s.target === "key" ? "selected" : ""}>Project KEY.md</option>
                  <option value="memory" ${s.target === "memory" ? "selected" : ""}>Global MEMORY.md</option>
                  <option value="user" ${s.target === "user" ? "selected" : ""}>Developer USER.md</option>
                </select>
                <button class="btn xs success" data-act="sug-approve" data-id="${esc(s.id)}">${icon("check", 11)} Approve</button>
                <button class="btn xs" data-act="sug-approve-rule" data-id="${esc(s.id)}" data-scope="${s.target === "key" ? "project" : "global"}" title="Write directly as native rule file">${icon("rules", 11)} Save as Rule</button>
                <button class="btn xs" data-act="sug-archive" data-id="${esc(s.id)}">Archive</button>
                <button class="btn xs danger" data-act="sug-reject" data-id="${esc(s.id)}">Reject</button>
              </div>
            </div>
            <textarea class="textarea" id="sug-text-${esc(s.id)}">${esc(s.content)}</textarea>
            ${s.reason ? `<div class="muted">Reason: ${esc(s.reason)}</div>` : ""}
          </div>
        `,
              )
              .join("")
          : `<div class="empty-state">No pending suggestions matching filter</div>`
      }
    `;
  } else if (state.memorySubTab === "project_log") {
    const items: UIMemoryEntry[] = mem.project || [];
    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <strong>${icon("journal", 14)} Project Auto Work Log (PROJECT_LOG.md)</strong>
          <div class="row">
            <input class="input" id="mem-search-input" placeholder="Filter logs..." value="${esc(state.memorySearch)}" style="width:170px;padding:3.5px 8px" />
            <button class="btn xs" data-act="mem-view-mode" data-mode="${state.memoryViewMode === "pretty" ? "raw" : "pretty"}">${state.memoryViewMode === "pretty" ? "Raw Mode" : "Card Mode"}</button>
          </div>
        </div>
        <div class="muted">The Stop hook auto-appends per-turn progress with zero tokens; click "Distill to KEY.md" on durable conventions.</div>
      </div>
      ${state.memoryViewMode === "raw" ? `<pre class="code-block" style="max-height:540px">${esc(mem.rawFiles?.project || "(empty)")}</pre>` : renderPagedList(state, "project", items)}
    `;
  } else if (state.memorySubTab === "key") {
    const branches: string[] = bs.gitBranches || [];
    const items: UIMemoryEntry[] = mem.key || [];
    const filteredByBranch =
      state.selectedKeyBranches.length > 0
        ? items.filter(
            (e) =>
              !e.branches ||
              e.branches.length === 0 ||
              e.branches.some((b) => state.selectedKeyBranches.includes(b)),
          )
        : items;

    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <strong>${icon("folder", 14)} Project Key Memory (KEY.md · Repo-Isolated)</strong>
          <div class="row">
            <input class="input" id="mem-search-input" placeholder="Search KEY..." value="${esc(state.memorySearch)}" style="width:160px;padding:3.5px 8px" />
            <button class="btn xs" data-act="mem-view-mode" data-mode="${state.memoryViewMode === "pretty" ? "raw" : "pretty"}">${state.memoryViewMode === "pretty" ? "Raw" : "Cards"}</button>
          </div>
        </div>
        ${
          branches.length > 0
            ? `<div class="row">
                <span class="muted">Filter by Git branch:</span>
                <button class="branch-chip ${state.selectedKeyBranches.length === 0 ? "active" : ""}" data-act="toggle-key-branch" data-branch="">All Branches</button>
                ${branches.map((b) => `<button class="branch-chip ${state.selectedKeyBranches.includes(b) ? "active" : ""}" data-act="toggle-key-branch" data-branch="${esc(b)}">${icon("branch", 10)} ${esc(b)}</button>`).join("")}
              </div>`
            : ""
        }
        <div class="row">
          <input class="input grow" id="add-key-content" placeholder="Add a project architecture, port, or convention memory..." />
          <input class="input" id="add-key-summary" placeholder="Summary (optional)" style="width:160px" />
          <button class="btn primary sm" data-act="add-entry" data-track="key">Write KEY</button>
        </div>
      </div>
      ${state.memoryViewMode === "raw" ? `<pre class="code-block" style="max-height:540px">${esc(mem.rawFiles?.key || "(empty)")}</pre>` : renderPagedList(state, "key", filteredByBranch)}
    `;
  } else if (state.memorySubTab === "rules") {
    const budgetCls = !nativeRules
      ? "ok"
      : nativeRules.overBudget
        ? "danger"
        : nativeRules.budgetPct >= 75
          ? "warn"
          : "ok";
    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <strong>${icon("rules", 15)} Native Rules Bridge & 20k Token Budget Meter</strong>
          <div class="row">
            <button class="btn sm primary" data-act="rule-open-editor" data-scope="project">${icon("plus", 12)} New Project Rule</button>
            <button class="btn sm" data-act="rule-open-editor" data-scope="global">${icon("plus", 12)} New Global Rule</button>
          </div>
        </div>
        ${
          nativeRules
            ? `<div class="row" style="justify-content:space-between">
                 <span class="muted">Antigravity loads these workspace and global rules at session start (24KB per-file cap, recommended total &lt; 20,000 tokens)</span>
                 <strong class="mono" style="font-size:12px">~${fmtTok(nativeRules.totalEstimatedTokens)} / 20k tok (${nativeRules.budgetPct}%)</strong>
               </div>
               <div class="budget-meter"><div class="budget-fill ${budgetCls}" style="width:${Math.min(100, nativeRules.budgetPct)}%"></div></div>`
            : `<div class="muted">Could not read native rules directory</div>`
        }
      </div>
      ${
        nativeRules
          ? `<div class="skills-dual-grid">
               <div class="skills-col col-project">
                 <div class="card-header">
                   <strong>Workspace Rules (AGENTS.md & .agents/rules/)</strong>
                   <span class="pill emerald">${nativeRules.projectRules.length}</span>
                 </div>
                 ${nativeRules.projectRules.map((r) => renderRuleCard(state, r)).join("") || `<div class="empty-state">No native workspace rules yet; export from KEY.md using "Export as Rule"</div>`}
               </div>
               <div class="skills-col col-global">
                 <div class="card-header">
                   <strong>Global & Plugin Rules (~/.gemini/config/rules/)</strong>
                   <span class="pill accent">${nativeRules.globalRules.length + nativeRules.pluginRules.length}</span>
                 </div>
                 ${nativeRules.globalRules.map((r) => renderRuleCard(state, r)).join("")}
                 ${nativeRules.pluginRules.map((r) => renderRuleCard(state, r)).join("")}
                 ${nativeRules.globalRules.length + nativeRules.pluginRules.length === 0 ? `<div class="empty-state">No global/plugin rules</div>` : ""}
               </div>
             </div>`
          : ""
      }
    `;
  } else if (state.memorySubTab === "global") {
    bodyHtml = `
      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <strong>${icon("globe", 14)} Global Shared Memory MEMORY.md (${(mem.memory || []).length})</strong>
          </div>
          <div class="row">
            <input class="input grow" id="add-memory-content" placeholder="Write cross-repo toolchain, OS, or environment facts..." />
            <input class="input" id="add-memory-summary" placeholder="Summary" style="width:120px" />
            <button class="btn primary sm" data-act="add-entry" data-track="memory">Write</button>
          </div>
          ${renderPagedList(state, "memory", mem.memory || [])}
        </div>
        <div class="card">
          <div class="card-header">
            <strong>${icon("user", 14)} Developer Profile USER.md (${(mem.user || []).length})</strong>
          </div>
          <div class="row">
            <input class="input grow" id="add-user-content" placeholder="Write personal language, code style, or review habits..." />
            <input class="input" id="add-user-summary" placeholder="Summary" style="width:120px" />
            <button class="btn primary sm" data-act="add-entry" data-track="user">Write</button>
          </div>
          ${renderPagedList(state, "user", mem.user || [])}
        </div>
      </div>
    `;
  } else if (state.memorySubTab === "daily_archive") {
    const dates: string[] = mem.dailyDates || [];
    bodyHtml = `
      <div class="card">
        <div class="card-header">
          <strong>${icon("calendar", 14)} Daily Logs (${esc(mem.selectedDailyDate || "")})</strong>
          <select class="select" id="daily-date-select">
            ${dates.map((d) => `<option value="${esc(d)}" ${d === mem.selectedDailyDate ? "selected" : ""}>${esc(d)}</option>`).join("")}
          </select>
        </div>
        ${renderPagedList(state, "daily", mem.daily || [])}
      </div>
      <div class="card">
        <div class="card-header"><strong>${icon("archive", 14)} Cold Archive</strong></div>
        <details><summary>KEY-archive.md (${(mem.keyArchive || []).length})</summary><div style="margin-top:6px">${renderPagedList(state, "key-archive", mem.keyArchive || [])}</div></details>
        <details><summary>MEMORY-archive.md (${(mem.memoryArchive || []).length})</summary><div style="margin-top:6px">${renderPagedList(state, "memory-archive", mem.memoryArchive || [])}</div></details>
        <details><summary>USER-archive.md (${(mem.userArchive || []).length})</summary><div style="margin-top:6px">${renderPagedList(state, "user-archive", mem.userArchive || [])}</div></details>
      </div>
    `;
  } else {
    const syncStatus = bs.gitSyncStatus || {};
    bodyHtml = `
      <div class="card">
        <div class="card-header"><strong>${icon("sync", 14)} Project Memory Git Sync</strong></div>
        <div class="muted">Run one-click <code>git pull / commit / push</code> on the central storage folder without polluting your repo's <code>git status</code>.</div>
        <div class="row">
          <input class="input grow" id="sync-remote-url" placeholder="Remote Git repository URL..." value="${esc(syncStatus.remoteUrl || "")}" />
          <button class="btn sm" data-act="git-sync" data-push="0">Pull & Commit</button>
          <button class="btn sm primary" data-act="git-sync" data-push="1">Commit & Push</button>
        </div>
        ${state.lastSyncMessage ? `<div class="pill accent">${esc(state.lastSyncMessage)}</div>` : ""}
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div class="row">
          ${icon("folder", 15)}
          <strong>${esc(proj?.name || "Unbound Project")}</strong>
          ${bs.currentBranch ? `<span class="pill emerald">${icon("branch", 11)} ${esc(bs.currentBranch)}</span>` : ""}
          <span class="pill ${isStorageWorkspace ? "amber" : "accent"}">${isStorageWorkspace ? "In-Repo Storage (.agents/memory)" : "Central Isolated Storage (Zero Git Noise)"}</span>
        </div>
        <div class="row">
          ${proj ? `<button class="btn xs" data-act="toggle-proj-storage" data-mode="${nextStorage}">Switch to ${isStorageWorkspace ? "Central Isolated" : "In-Repo (.agents)"} Storage</button>` : ""}
        </div>
      </div>
      <div class="scope-matrix">
        <div class="scope-card user"><span class="muted">USER.md Profile</span><strong class="mono">${(mem.user || []).length}</strong></div>
        <div class="scope-card global"><span class="muted">MEMORY.md Global</span><strong class="mono">${(mem.memory || []).length}</strong></div>
        <div class="scope-card project"><span class="muted">KEY.md & Logs</span><strong class="mono">${(mem.key || []).length} key · ${(mem.project || []).length} logs</strong></div>
      </div>
      <div class="subtabs">
        <button class="subtab-btn ${state.memorySubTab === "suggestions" ? "active" : ""}" data-act="mem-sub" data-sub="suggestions">Pending Suggestions ${suggestions.length > 0 ? `<span class="badge-count">${suggestions.length}</span>` : ""}</button>
        <button class="subtab-btn ${state.memorySubTab === "project_log" ? "active" : ""}" data-act="mem-sub" data-sub="project_log">Project Log (${(mem.project || []).length})</button>
        <button class="subtab-btn ${state.memorySubTab === "key" ? "active" : ""}" data-act="mem-sub" data-sub="key">KEY.md (${(mem.key || []).length})</button>
        <button class="subtab-btn ${state.memorySubTab === "rules" ? "active" : ""}" data-act="mem-sub" data-sub="rules">Native Rules (.agents/rules)</button>
        <button class="subtab-btn ${state.memorySubTab === "global" ? "active" : ""}" data-act="mem-sub" data-sub="global">Global MEMORY & USER</button>
        <button class="subtab-btn ${state.memorySubTab === "daily_archive" ? "active" : ""}" data-act="mem-sub" data-sub="daily_archive">Daily & Archive</button>
        <button class="subtab-btn ${state.memorySubTab === "sync" ? "active" : ""}" data-act="mem-sub" data-sub="sync">Git Sync</button>
      </div>
    </div>
    ${bodyHtml}
  `;
}
