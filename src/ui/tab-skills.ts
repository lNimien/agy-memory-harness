import {
  type UISkill,
  type UIState,
  esc,
  renderTranslationBlock,
  setTranslationSource,
} from "./helpers";
import { BUILTIN_SKILL_ZH_GLOSS, hasEnglishContent } from "./i18n";
import { icon } from "./icons";

function renderSkillRow(state: UIState, s: UISkill): string {
  const tKey = `skill-desc:${s.scope}:${s.dirPath}`;
  setTranslationSource(tKey, s.description || s.name);
  const zhGloss = !state.translations[tKey] && BUILTIN_SKILL_ZH_GLOSS[s.name]
    ? `<div class="muted" style="font-size:11.5px;color:var(--accent)">💡 ${esc(BUILTIN_SKILL_ZH_GLOSS[s.name])}</div>`
    : "";
  const isEditing = state.selectedSkillDir === s.dirPath;

  let actions = "";
  if (s.scope === "project" || s.scope === "global") {
    const oppLabel = s.scope === "project" ? "↗ Promote" : "↙ Demote";
    const copyOppLabel = s.scope === "project" ? "+ Sync Global" : "+ Copy Project";
    actions = `
      <button class="btn xs" data-act="skill-inspect" data-dir="${esc(s.dirPath)}" data-name="${esc(s.name)}" data-scope="${esc(s.scope)}">${icon("edit", 11)} Edit</button>
      <button class="btn xs" data-act="skill-toggle" data-name="${esc(s.name)}" data-scope="${esc(s.scope)}" data-enable="${s.enabled ? "0" : "1"}">${s.enabled ? "Disable" : "Enable"}</button>
      <button class="btn xs" data-act="skill-migrate" data-name="${esc(s.name)}" data-from="${esc(s.scope)}" data-move="1">${oppLabel}</button>
      <button class="btn xs" data-act="skill-migrate" data-name="${esc(s.name)}" data-from="${esc(s.scope)}" data-move="0">${copyOppLabel}</button>
      <button class="btn xs danger" data-act="skill-delete" data-name="${esc(s.name)}" data-scope="${esc(s.scope)}">${icon("trash", 11)}</button>
    `;
  } else {
    actions = `
      <button class="btn xs" data-act="skill-inspect" data-dir="${esc(s.dirPath)}" data-name="${esc(s.name)}" data-scope="${esc(s.scope)}">${icon("eye", 11)} Read SKILL.md</button>
      <button class="btn xs primary" data-act="skill-fork" data-name="${esc(s.name)}" data-dir="${esc(s.dirPath)}" data-target="project">${icon("fork", 11)} Fork to Project</button>
      <button class="btn xs" data-act="skill-fork" data-name="${esc(s.name)}" data-dir="${esc(s.dirPath)}" data-target="global">${icon("globe", 11)} Fork to Global</button>
    `;
  }

  return `
    <div class="skill-row ${isEditing ? "active-edit" : ""}">
      <div class="row" style="justify-content:space-between">
        <div class="row">
          <strong class="mono" style="font-size:12.5px">${esc(s.name)}</strong>
          ${s.pluginName ? `<span class="pill indigo">${esc(s.pluginName)}</span>` : ""}
          <span class="pill ${s.enabled ? "emerald" : "rose"}">${s.enabled ? "Enabled" : "Disabled"}</span>
        </div>
        <div class="row">
          ${hasEnglishContent(s.description) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(tKey)}">${icon("translate", 11)} Translate</button>` : ""}
        </div>
      </div>
      <div class="muted" style="font-size:12px">${esc(s.description || "(No description)")}</div>
      ${zhGloss}
      ${renderTranslationBlock(state, tKey, true)}
      <div class="row" style="gap:4px">${actions}</div>
    </div>
  `;
}

function renderInlineSkillEditor(state: UIState): string {
  if (!state.selectedSkillDir) return "";
  const isReadonly = state.selectedSkillScope === "builtin" || state.selectedSkillScope === "plugin";
  const fileKey = `skill-file:${state.selectedSkillDir}:${state.selectedSkillFileRel}`;
  setTranslationSource(fileKey, state.selectedSkillFileContent || "");

  return `
    <div class="card elevated" style="border:1px solid var(--accent);padding:12px 14px 14px;overflow:visible">
      <div class="card-header">
        <div class="row">
          ${icon("code", 15)}
          <strong class="mono">${esc(state.selectedSkillName || "Skill")}</strong>
          <span class="pill ${isReadonly ? "indigo" : "emerald"}">${isReadonly ? "Read-only preview (fork to edit)" : "Multi-file editor"}</span>
          <span class="muted mono" style="font-size:11px">${esc(state.selectedSkillDir)}</span>
        </div>
        <div class="row">
          <button class="btn xs" data-act="translate-item" data-tkey="${esc(fileKey)}">${icon("translate", 12)} Translate File</button>
          <button class="btn xs" data-act="skill-close-editor">${icon("x", 12)} Close</button>
        </div>
      </div>
      <div class="row" style="justify-content:space-between">
        <div class="row">
          <span class="muted">Current file:</span>
          <select class="select" id="skill-file-select">
            ${(state.selectedSkillFiles || ["SKILL.md"])
              .map((f) => `<option value="${esc(f)}" ${f === state.selectedSkillFileRel ? "selected" : ""}>${esc(f)}</option>`)
              .join("")}
          </select>
          ${
            !isReadonly && state.selectedSkillFileRel !== "SKILL.md"
              ? `<button class="btn xs danger" data-act="skill-del-subfile">${icon("trash", 11)} Delete Subfile</button>`
              : ""
          }
        </div>
        ${
          !isReadonly
            ? `<div class="row">
                <input class="input" id="skill-new-subfile-name" placeholder="scripts/run.py or references/guide.md" style="width:270px;max-width:100%;padding:3.5px 8px" />
                <button class="btn xs" data-act="skill-add-subfile">${icon("plus", 11)} Add Subfile</button>
              </div>`
            : ""
        }
      </div>
      <textarea class="textarea mono" id="skill-file-editor" style="min-height:170px;max-height:320px" ${isReadonly ? "readonly" : ""}>${esc(state.selectedSkillFileContent)}</textarea>
      ${renderTranslationBlock(state, fileKey)}
      ${
        !isReadonly
          ? `<div class="row" style="justify-content:flex-end;padding-top:2px"><button class="btn primary sm" data-act="skill-save-file">${icon("check", 13)} Save ${esc(state.selectedSkillFileRel)}</button></div>`
          : ""
      }
    </div>
  `;
}

export function renderSkillsTab(state: UIState): string {
  const bs = state.bootstrap;
  if (!bs) return `<div class="empty-state">Loading...</div>`;

  const allSkills: UISkill[] = bs.skills || [];
  const q = state.skillSearch.trim().toLowerCase();
  const match = (s: UISkill) =>
    !q ||
    s.name.toLowerCase().includes(q) ||
    (s.description || "").toLowerCase().includes(q) ||
    (s.pluginName || "").toLowerCase().includes(q);

  const projectSkills = allSkills.filter((s) => s.scope === "project" && match(s));
  const globalSkills = allSkills.filter((s) => s.scope === "global" && match(s));
  const ecoSkills = allSkills.filter(
    (s) => (s.scope === "builtin" || s.scope === "plugin") && match(s),
  );
  const pendingSkills = allSkills.filter((s) => s.scope === "pending");

  let bodyHtml = "";
  if (state.skillSubTab === "pending") {
    bodyHtml =
      pendingSkills.length > 0
        ? pendingSkills
            .map(
              (s) => `
          <div class="card">
            <div class="card-header">
              <div class="row">
                <span class="pill amber">Pending Approval</span>
                <strong class="mono">${esc(s.name)}</strong>
                <span class="muted">Suggested scope: ${s.targetScope === "project" ? "Project" : "Global"}</span>
              </div>
              <div class="row">
                <button class="btn xs" data-act="skill-inspect" data-dir="${esc(s.dirPath)}" data-name="${esc(s.name)}" data-scope="global">${icon("eye", 11)} View Content</button>
                <button class="btn xs success" data-act="skill-approve" data-name="${esc(s.name)}" data-scope="project">Approve → Project</button>
                <button class="btn xs primary" data-act="skill-approve" data-name="${esc(s.name)}" data-scope="global">Approve → Global</button>
                <button class="btn xs danger" data-act="skill-reject" data-name="${esc(s.name)}">Discard</button>
              </div>
            </div>
            <div class="muted">${esc(s.description)}</div>
          </div>
        `,
            )
            .join("")
        : `<div class="empty-state">No pending skill proposals</div>`;
  } else if (state.skillSubTab === "ecosystem") {
    bodyHtml = `
      <div class="muted">Built-in Antigravity skills and skills from currently enabled plugins in <code>config.json</code> (disabled plugins are filtered out). Any read-only skill can be forked to Project or Global for customization:</div>
      <div class="grid-2">
        ${ecoSkills.map((s) => renderSkillRow(state, s)).join("") || `<div class="empty-state">No matching ecosystem skills</div>`}
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="skills-dual-grid">
        <div class="skills-col col-project">
          <div class="card-header">
            <div class="row">
              ${icon("folder", 15)}
              <strong>Project Skills (.agents/skills)</strong>
              <span class="pill emerald">${projectSkills.length}</span>
            </div>
            <button class="btn xs primary" data-act="skill-open-create" data-scope="project">${icon("plus", 12)} New Project Skill</button>
          </div>
          <div class="muted mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis">${esc(bs.activeWorkspacePath || "No local workspace bound")}</div>
          ${
            projectSkills.length > 0
              ? projectSkills.map((s) => renderSkillRow(state, s)).join("")
              : `<div class="empty-state">No custom skills in this project yet; fork from Global on the right or click New above</div>`
          }
        </div>

        <div class="skills-col col-global">
          <div class="card-header">
            <div class="row">
              ${icon("globe", 15)}
              <strong>Global Skills (~/.gemini/config/skills)</strong>
              <span class="pill accent">${globalSkills.length}</span>
            </div>
            <button class="btn xs primary" data-act="skill-open-create" data-scope="global">${icon("plus", 12)} New Global Skill</button>
          </div>
          <div class="muted mono" style="font-size:11px">Active automatically across all projects and sessions</div>
          ${
            globalSkills.length > 0
              ? globalSkills.map((s) => renderSkillRow(state, s)).join("")
              : `<div class="empty-state">No global personal skills yet; use "↗ Promote" on a mature project skill</div>`
          }
        </div>
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div class="subtabs">
          <button class="subtab-btn ${state.skillSubTab === "dual" ? "active" : ""}" data-act="skill-sub" data-sub="dual">Project ⇄ Global Studio</button>
          <button class="subtab-btn ${state.skillSubTab === "ecosystem" ? "active" : ""}" data-act="skill-sub" data-sub="ecosystem">Built-in & Plugins (${ecoSkills.length})</button>
          <button class="subtab-btn ${state.skillSubTab === "pending" ? "active" : ""}" data-act="skill-sub" data-sub="pending">Pending Review ${pendingSkills.length > 0 ? `<span class="badge-count">${pendingSkills.length}</span>` : ""}</button>
        </div>
        <div class="row">
          <input class="input" id="skill-search-input" placeholder="Search skill name or description..." value="${esc(state.skillSearch)}" style="width:170px;padding:4px 8px" />
          <button class="btn sm" data-act="translate-skills-page">${icon("translate", 12)} Translate Descriptions</button>
          ${state.canSendMessage ? `<button class="btn sm" data-act="distill-skill-prompt">${icon("spark", 12)} Distill Skill from Turn</button>` : ""}
        </div>
      </div>
    </div>
    ${renderInlineSkillEditor(state)}
    ${bodyHtml}
  `;
}
