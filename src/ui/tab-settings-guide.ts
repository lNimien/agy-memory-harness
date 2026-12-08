import {
  type UIState,
  esc,
  renderTranslationBlock,
  setTranslationSource,
} from "./helpers";
import { icon } from "./icons";

function renderGuideSubTab(state: UIState): string {
  const promptChips = [
    {
      label: "Distill project convention to KEY.md",
      cmd: 'Call memory(action="propose", target="key") to record our agreed build commands, ports, or troubleshooting lessons.',
    },
    {
      label: "Check previous project progress",
      cmd: "Inspect the current project's PROJECT_LOG.md and pending todos, then tell me where we left off and what comes next.",
    },
    {
      label: "Save current workflow as a Skill",
      cmd: 'Call skill_manage(action="create", targetScope="project") to turn this troubleshooting workflow into a reusable skill.',
    },
    {
      label: "Add cross-session project todo",
      cmd: 'Use dtodo(action="add", track="project", quadrant="q1") to record the next unfinished task in project todos.',
    },
  ];

  const guideModules = [
    {
      cls: "cyan",
      ico: "live" as const,
      title: "1. Live Session & Project Auto-Follow",
      desc: "Switching between active, historical, or different workspace conversations automatically syncs trajectories, KEY.md, project logs, skills, and todos via host window titles, focus events, and lightweight polling—or pin any session from the topbar pill.",
    },
    {
      cls: "indigo",
      ico: "trace" as const,
      title: "2. Deep Trajectory Inspector & Translation",
      desc: "Master-detail inspector: Row 0 reveals injected native rules, 20k token budget load, hidden system prompts, and compacted summaries; each turn expands model thinking chains and tool timings (Hook / native timestamps) with one-click translation.",
    },
    {
      cls: "amber",
      ico: "skills" as const,
      title: "3. Project <-> Global Dual-Pane Skill Studio",
      desc: "Displays project (.agents/skills) alongside global (~/.gemini/config/skills) skills. Create multi-file skills (including scripts / references) via wizard, edit inline, toggle, promote to global, or fork built-in/plugin skills into your project.",
    },
    {
      cls: "emerald",
      ico: "memory" as const,
      title: "4. Zero-Pollution Auto Logs <-> Native Rules Bridge",
      desc: "The Stop hook appends PROJECT_LOG.md and daily logs after every turn in isolated central storage with zero git status clutter. Export any KEY.md entry to native .agents/rules/*.md or import legacy rules back into clean memory.",
    },
    {
      cls: "rose",
      ico: "todos" as const,
      title: "5. Persistent 4-Quadrant Cross-Session Todos (dtodo)",
      desc: "Single-session step checklists disappear in new chats; dtodo persists tasks across Project, Work, Daily, and Personal tracks so priorities and due dates carry over automatically.",
    },
  ];

  return `
    <div class="card">
      <div class="card-header">
        <strong>${icon("book", 15)} Memory Harness v0.4 · Companion Workbench</strong>
        <span class="pill accent">Zero Duplication · Built for Antigravity</span>
      </div>
      <div class="muted">Instead of duplicating native file diffs or terminals (use Overview / Orchestrator for those), this workbench adds <strong>deep trajectory inspection, on-demand translation, visual dual-scope skills, zero-pollution project logs, and cross-session todos</strong>.</div>
    </div>

    <div class="grid-2">
      ${guideModules
        .map(
          (m) => `
        <div class="guide-card">
          <div class="guide-ico ${m.cls}">${icon(m.ico, 17)}</div>
          <div style="display:flex;flex-direction:column;gap:4px">
            <strong style="font-size:13px">${esc(m.title)}</strong>
            <div class="muted" style="line-height:1.55">${esc(m.desc)}</div>
          </div>
        </div>
      `,
        )
        .join("")}
    </div>

    <div class="card">
      <div class="card-header">
        <strong>${icon("spark", 15)} Quick Natural-Language Prompt Chips (Send or Copy)</strong>
      </div>
      <div class="grid-2">
        ${promptChips
          .map(
            (c) => `
          <div class="cmd-chip">
            <div style="min-width:0">
              <div style="font-weight:600;font-size:12px">${esc(c.label)}</div>
              <div class="muted mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(c.cmd)}</div>
            </div>
            <div class="row" style="flex-shrink:0">
              <button class="btn xs" data-act="copy-prompt-chip" data-text="${esc(c.cmd)}">${icon("copy", 11)}</button>
              ${state.canSendMessage ? `<button class="btn xs primary" data-act="send-prompt-chip" data-text="${esc(c.cmd)}">${icon("send", 11)} Send</button>` : ""}
            </div>
          </div>
        `,
          )
          .join("")}
      </div>
    </div>
  `;
}

function renderConfigSubTab(state: UIState): string {
  const s = state.bootstrap?.settings || {};
  const toggleItem = (id: string, title: string, desc: string, checked: boolean) => `
    <label class="toggle-row">
      <div>
        <div style="font-weight:600;font-size:12.5px">${esc(title)}</div>
        <div class="muted" style="font-size:11.5px">${esc(desc)}</div>
      </div>
      <input type="checkbox" class="toggle-switch" id="${esc(id)}" ${checked ? "checked" : ""} />
    </label>
  `;

  return `
    <div class="card">
      <div class="card-header">
        <strong>${icon("memory", 15)} Memory Injection & Auto-Journal Policy</strong>
      </div>
      <div class="grid-2">
        ${toggleItem("cfg-auto-journal", "Stop hook auto-journals work logs", "Appends PROJECT_LOG.md and daily logs after each turn with zero model tokens", Boolean(s.autoJournalEnabled))}
        ${toggleItem("cfg-inject-log", "Inject recent project log & top 5 todos on start", "Preloads the latest 3 log entries in new sessions so context resumes smoothly", Boolean(s.injectRecentProjectLog ?? true))}
        ${toggleItem("cfg-branch-filter", "Filter KEY.md by current Git branch", "Only injects shared rules and memories matching the active feature branch", Boolean(s.keyBranchFilter))}
        ${toggleItem("cfg-review-enabled", "Remind memory/skill distillation every N turns", "Prompts the AI to review and queue durable lessons for approval", Boolean(s.reviewEnabled))}
        ${toggleItem("cfg-direct-write", "Allow model to write durable memory directly", "Off (recommended) = proposals enter quarantine first; On = writes straight to KEY/MEMORY", Boolean(s.directWriteMemory))}
      </div>
      <div class="row" style="margin-top:4px">
        <span class="muted">Review interval (turns):</span>
        <input class="input" type="number" id="cfg-review-interval" value="${Number(s.reviewInterval || 10)}" min="1" max="100" style="width:74px" />
        <span class="muted">Startup snapshot budget (bytes):</span>
        <input class="input" type="number" id="cfg-snapshot-bytes" value="${Number(s.snapshotMaxBytes || 5500)}" min="1500" max="24000" step="500" style="width:90px" />
        <span class="muted">End-of-turn badge:</span>
        <select class="select" id="cfg-badge-mode">
          <option value="event" ${s.inlineBadgeMode === "event" ? "selected" : ""}>On event (when pending or due, recommended)</option>
          <option value="always" ${s.inlineBadgeMode === "always" ? "selected" : ""}>Every turn</option>
          <option value="off" ${s.inlineBadgeMode === "off" ? "selected" : ""}>Off</option>
        </select>
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <strong>${icon("translate", 15)} Appearance, Language & Translation</strong>
      </div>
      <div class="grid-2">
        <div class="row">
          <span class="muted" style="width:92px">UI Theme</span>
          <select class="select grow" id="cfg-ui-theme">
            <option value="auto" ${state.uiTheme === "auto" ? "selected" : ""}>Follow Host / System (Auto)</option>
            <option value="light" ${state.uiTheme === "light" ? "selected" : ""}>Light</option>
            <option value="dark" ${state.uiTheme === "dark" ? "selected" : ""}>Dark</option>
          </select>
        </div>
        <div class="row">
          <span class="muted" style="width:92px">UI Language</span>
          <select class="select grow" id="cfg-ui-lang">
            <option value="en" ${s.uiLang !== "zh" ? "selected" : ""}>English (Default)</option>
            <option value="zh" ${s.uiLang === "zh" ? "selected" : ""}>Simplified Chinese</option>
          </select>
        </div>
        <div class="row">
          <span class="muted" style="width:92px">Custom Model</span>
          <input class="input grow" id="cfg-trans-model" placeholder="Leave blank for built-in key-free translation (e.g. gpt-4o-mini)" value="${esc(s.translationModel || "")}" />
        </div>
        <div class="row">
          <span class="muted" style="width:92px">API Endpoint</span>
          <input class="input grow" id="cfg-trans-endpoint" placeholder="Leave blank for built-in endpoint; or enter https://.../v1" value="${esc(s.translationEndpoint || "")}" />
        </div>
        <div class="row">
          <span class="muted" style="width:92px">API Key (Opt.)</span>
          <input class="input grow" type="password" id="cfg-trans-apikey" placeholder="Only needed with a custom endpoint" value="${esc(s.translationApiKey || "")}" />
        </div>
      </div>
      <div class="row" style="justify-content:flex-end;margin-top:4px">
        <button class="btn primary" data-act="save-settings">${icon("check", 14)} Save & Apply Settings</button>
      </div>
    </div>
  `;
}

function renderBackupSubTab(state: UIState): string {
  const bs = state.bootstrap || {};
  const globalDir = bs.memories?.globalDir || "";
  const projDir = bs.memories?.projectMemoryDir || "";
  const testSampleKey = "about-trans-test";
  setTranslationSource(
    testSampleKey,
    "Memory Harness keeps per-project KEY memory strictly isolated while bridging seamlessly with native Antigravity rules.",
  );

  return `
    <div class="card">
      <div class="card-header">
        <strong>${icon("download", 15)} Export All Memory & Todos (Portable JSON Backup)</strong>
        <button class="btn primary sm" data-act="export-backup">${icon("download", 13)} Export Backup Now</button>
      </div>
      <div class="muted">Packages global USER/MEMORY, all project KEY/logs, and 4-track todos into JSON for machine migration.</div>
      <div class="row">
        <input class="input grow" id="backup-export-path" placeholder="Leave blank to export to plugin_data/backups/memory-harness-backup-YYYY-MM-DD.json" />
      </div>
      ${state.lastBackupReport ? `<div class="pill emerald">${esc(state.lastBackupReport)}</div>` : ""}
    </div>

    <div class="card">
      <div class="card-header">
        <strong>${icon("upload", 15)} Import from Backup Bundle or Markdown Memory Directory</strong>
        <button class="btn primary sm" data-act="import-backup">${icon("upload", 13)} Import (Auto-Dedup)</button>
      </div>
      <div class="muted">Supports JSON backups and any <code>§</code>-delimited memory folder (auto-detects USER/MEMORY/KEY/TODO with Bigram-Jaccard deduplication).</div>
      <div class="row">
        <input class="input grow" id="backup-import-path" placeholder="Enter absolute path to backup JSON file or memory folder..." />
      </div>
    </div>

    <div class="card elevated">
      <div class="card-header">
        <strong>${icon("orbit", 15)} Antigravity Memory Harness · v${esc(bs.version || "0.4.0")}</strong>
        <span class="pill accent">Zero-Dependency ESM · MCP Apps</span>
      </div>
      <div class="muted">
        <strong>Data Root:</strong> <code>${esc(bs.dataDir || "")}</code><br/>
        ${globalDir ? `<strong>Global Memory:</strong> <code>${esc(globalDir)}</code> <button class="btn xs" data-act="open-file" data-path="${esc(globalDir + "/MEMORY.md")}">Open MEMORY.md</button><br/>` : ""}
        ${projDir ? `<strong>Project Memory:</strong> <code>${esc(projDir)}</code> <button class="btn xs" data-act="open-file" data-path="${esc(projDir + "/KEY.md")}">Open KEY.md</button>` : ""}
      </div>
      <div class="row">
        <button class="btn sm" data-act="translate-item" data-tkey="${testSampleKey}">${icon("translate", 12)} Test Translation Link</button>
      </div>
      ${renderTranslationBlock(state, testSampleKey, true)}
    </div>
  `;
}

export function renderSettingsTab(state: UIState): string {
  return `
    <div class="card">
      <div class="subtabs">
        <button class="subtab-btn ${state.settingsSubTab === "guide" ? "active" : ""}" data-act="settings-sub" data-sub="guide">${icon("book", 13)} User Guide</button>
        <button class="subtab-btn ${state.settingsSubTab === "config" ? "active" : ""}" data-act="settings-sub" data-sub="config">${icon("sliders", 13)} Settings, Theme & Translation</button>
        <button class="subtab-btn ${state.settingsSubTab === "backup" ? "active" : ""}" data-act="settings-sub" data-sub="backup">${icon("archive", 13)} Backup & Environment</button>
      </div>
    </div>
    ${
      state.settingsSubTab === "guide"
        ? renderGuideSubTab(state)
        : state.settingsSubTab === "config"
          ? renderConfigSubTab(state)
          : renderBackupSubTab(state)
    }
  `;
}
