import {
  type NativeRuleItem,
  type NativeRulesInspection,
  type SelectedTraceItem,
  type UIState,
  esc,
  fmtBytes,
  fmtDur,
  fmtTok,
  setTranslationSource,
  renderTranslationBlock,
  shortTime,
  timingBadgeText,
} from "./helpers";
import { hasEnglishContent, L } from "./i18n";
import { icon } from "./icons";

interface FlatSelectionNode {
  item: SelectedTraceItem;
  label: string;
}

function sameSelection(a: SelectedTraceItem | null, b: SelectedTraceItem): boolean {
  if (!a || a.kind !== b.kind) return false;
  if (a.kind === "init" && b.kind === "init") return true;
  if (a.kind === "turn" && b.kind === "turn") return a.turnIndex === b.turnIndex;
  if (a.kind === "ctx" && b.kind === "ctx") {
    return a.turnIndex === b.turnIndex && a.stepIndex === b.stepIndex;
  }
  if (a.kind === "model" && b.kind === "model") {
    return a.turnIndex === b.turnIndex && a.stepIndex === b.stepIndex;
  }
  if (a.kind === "tool" && b.kind === "tool") {
    return a.turnIndex === b.turnIndex && a.stepIndex === b.stepIndex && a.toolIdx === b.toolIdx;
  }
  return false;
}

function buildNavOrder(traj: any): FlatSelectionNode[] {
  const list: FlatSelectionNode[] = [{ item: { kind: "init" }, label: "Initial Context" }];
  for (const turn of traj?.turns || []) {
    list.push({ item: { kind: "turn", turnIndex: turn.turnIndex }, label: `Turn ${turn.turnIndex}` });
    const events = Array.isArray(turn.events) ? turn.events : [];
    const seenToolStep = new Map<number, number>();
    for (const ev of events) {
      if (ev.kind === "context") {
        list.push({
          item: { kind: "ctx", turnIndex: turn.turnIndex, stepIndex: ev.stepIndex },
          label: `Inject #${ev.stepIndex}`,
        });
      } else if (ev.kind === "model") {
        list.push({
          item: { kind: "model", turnIndex: turn.turnIndex, stepIndex: ev.stepIndex },
          label: `Model #${ev.stepIndex}`,
        });
      } else if (ev.kind === "tool") {
        const idx = seenToolStep.get(ev.stepIndex) || 0;
        seenToolStep.set(ev.stepIndex, idx + 1);
        list.push({
          item: {
            kind: "tool",
            turnIndex: turn.turnIndex,
            stepIndex: ev.stepIndex,
            toolIdx: idx,
          },
          label: `Tool ${ev.tool?.toolName || ""}`,
        });
      }
    }
  }
  return list;
}

function renderRuleSummaryList(rules: NativeRuleItem[], scopeLabel: string, scopeColor: string): string {
  if (rules.length === 0) return `<div class="muted">${scopeLabel}: No active files</div>`;
  return rules
    .map(
      (r) => `
      <div class="skill-row">
        <div class="row" style="justify-content:space-between">
          <div class="row">
            <span class="pill ${scopeColor}">${esc(scopeLabel)}</span>
            <strong class="mono" style="font-size:12px">${esc(r.relPath)}</strong>
            ${r.overFileCap ? `<span class="pill rose">Exceeds 24KB cap</span>` : ""}
          </div>
          <div class="row">
            <span class="muted mono">${fmtBytes(r.sizeBytes)} · ~${fmtTok(r.estimatedTokens)} tok</span>
            ${
              r.editable
                ? `<button class="btn xs" data-act="rule-open-editor" data-scope="${esc(r.scope)}" data-path="${esc(r.filePath)}" data-name="${esc(r.name)}">${icon("edit", 11)} Edit</button>`
                : ""
            }
          </div>
        </div>
        <div class="muted" style="font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(r.preview)}</div>
      </div>
    `,
    )
    .join("");
}

function renderDetailInspector(
  state: UIState,
  traj: any,
  bs: any,
  navOrder: FlatSelectionNode[],
  selected: SelectedTraceItem,
): string {
  const curIdx = navOrder.findIndex((n) => sameSelection(selected, n.item));
  const hasPrev = curIdx > 0;
  const hasNext = curIdx >= 0 && curIdx < navOrder.length - 1;
  const curCid = String(bs.activeConvId || traj?.conversationId || "");
  const bookmarks: any[] = traj?.bookmarks || [];
  const isBm = (turnIdx: number, stepIdx: number) =>
    bookmarks.some((b) => b.turnIndex === turnIdx && b.stepIndex === stepIdx);

  const navBar = `
    <div class="card-header" style="padding-bottom:6px;border-bottom:1px solid var(--border-subtle)">
      <div class="row">
        <strong style="font-size:12.5px">${esc(navOrder[curIdx]?.label || "Detail Inspector")}</strong>
        <span class="pill">${curIdx + 1} / ${navOrder.length}</span>
      </div>
      <div class="row">
        <button class="btn xs" data-act="trace-nav-prev" ${hasPrev ? "" : "disabled"}>← Prev</button>
        <button class="btn xs" data-act="trace-nav-next" ${hasNext ? "" : "disabled"}>Next →</button>
      </div>
    </div>
  `;

  if (selected.kind === "init") {
    const snap = traj?.initialContextSnapshot || {};
    const rules: NativeRulesInspection | null = bs.nativeRules || null;
    const budgetPct = rules ? Math.min(100, rules.budgetPct) : 0;
    const budgetCls = !rules
      ? "ok"
      : rules.overBudget
        ? "danger"
        : rules.budgetPct >= 75
          ? "warn"
          : "ok";
    const sub = state.inspectorSubTab || "detail";

    let bodyHtml = "";
    if (sub === "rules") {
      bodyHtml = rules
        ? `
        <div class="row" style="justify-content:space-between">
          <span class="muted">Aggregate load of native rules & guides (recommended limit: 20,000 tokens)</span>
          <span class="mono" style="font-size:12px">~${fmtTok(rules.totalEstimatedTokens)} / ${fmtTok(rules.budgetLimitTokens)} tok (${rules.budgetPct}%)</span>
        </div>
        <div class="budget-meter"><div class="budget-fill ${budgetCls}" style="width:${budgetPct}%"></div></div>
        <div style="display:flex;flex-direction:column;gap:6px;margin-top:4px">
          ${renderRuleSummaryList(rules.projectRules || [], "Workspace Rules", "emerald")}
          ${renderRuleSummaryList(rules.globalRules || [], "Global Rules", "accent")}
          ${renderRuleSummaryList(rules.pluginRules || [], "Enabled Plugin Rules", "indigo")}
        </div>
      `
        : `<div class="empty-state">No native rule files detected</div>`;
    } else if (sub === "tools") {
      const tools: string[] = snap.distinctTools || [];
      bodyHtml = `
        <div class="muted">Tools invoked by the model in this session (${tools.length} total):</div>
        <div class="row" style="gap:6px;margin-top:4px">
          ${tools.length > 0 ? tools.map((t) => `<span class="pill mono">${esc(t)}</span>`).join("") : `<span class="muted">No tool calls recorded yet</span>`}
        </div>
      `;
    } else {
      const sysMsgs: any[] = snap.systemMessages || [];
      const notices: string[] = snap.userSettingsNotices || [];
      const sumText = String(snap.contextSummary || "");
      const metaText = String(snap.additionalMetadata || "");
      const sumKey = `init-sum:${curCid}`;
      if (sumText) setTranslationSource(sumKey, sumText);

      bodyHtml = `
        <div class="row" style="gap:6px">
          ${snap.firstModel ? `<span class="pill indigo">First Model: ${esc(snap.firstModel)}</span>` : ""}
          ${snap.workspacePath ? `<span class="pill emerald mono">${esc(snap.workspacePath)}</span>` : ""}
          ${rules ? `<span class="pill ${rules.overBudget ? "rose" : "accent"}">Rule Budget ${rules.budgetPct}%</span>` : ""}
        </div>
        ${
          notices.length > 0
            ? `<div class="card elevated"><strong style="font-size:12px">Host User Settings (&lt;user_settings&gt;)</strong><pre class="code-block">${esc(notices.join("\n"))}</pre></div>`
            : ""
        }
        ${
          metaText
            ? `<details><summary>Environment & Metadata (WORKSPACE / OS / Timezone)</summary><pre class="code-block" style="margin-top:6px">${esc(metaText)}</pre></details>`
            : ""
        }
        ${
          sumText
            ? `
            <div class="card elevated">
              <div class="card-header">
                <strong style="font-size:12px">Compacted Context Summary (&lt;CONTEXT_SUMMARY&gt;)</strong>
                ${hasEnglishContent(sumText) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(sumKey)}">${icon("translate", 12)} Translate</button>` : ""}
              </div>
              <pre class="code-block">${esc(sumText)}</pre>
              ${renderTranslationBlock(state, sumKey, true)}
            </div>
          `
            : ""
        }
        <div style="display:flex;flex-direction:column;gap:6px">
          <strong style="font-size:12px">Hidden System Injections (${sysMsgs.length})</strong>
          ${
            sysMsgs.length > 0
              ? sysMsgs
                  .map((m) => {
                    const mKey = `sys:${curCid}:${m.stepIndex}`;
                    setTranslationSource(mKey, m.fullText || m.preview);
                    return `
                      <div class="skill-row">
                        <div class="row" style="justify-content:space-between">
                          <div class="row">
                            <span class="tag ctx">${esc(m.label)}</span>
                            <span class="muted mono">#${m.stepIndex}</span>
                          </div>
                          <div class="row">
                            ${hasEnglishContent(m.fullText || m.preview) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(mKey)}">${icon("translate", 11)} Translate</button>` : ""}
                            ${m.truncated ? `<button class="btn xs" data-act="step-full" data-step="${m.stepIndex}">Full</button>` : ""}
                          </div>
                        </div>
                        <pre class="code-block">${esc(m.fullText || m.preview)}</pre>
                        ${renderTranslationBlock(state, mKey, true)}
                      </div>
                    `;
                  })
                  .join("")
              : `<div class="muted">No hidden system injection messages captured in turn 1 (may have been injected directly into RULES / USER SETTINGS above).</div>`
          }
        </div>
      `;
    }

    return `
      <div class="card">
        ${navBar}
        <div class="subtabs">
          <button class="subtab-btn ${sub === "detail" ? "active" : ""}" data-act="inspector-sub" data-sub="detail">System & Memory</button>
          <button class="subtab-btn ${sub === "rules" ? "active" : ""}" data-act="inspector-sub" data-sub="rules">Native Rules & 20k (${(rules?.projectRules.length || 0) + (rules?.globalRules.length || 0)})</button>
          <button class="subtab-btn ${sub === "tools" ? "active" : ""}" data-act="inspector-sub" data-sub="tools">Tools (${(snap.distinctTools || []).length})</button>
        </div>
        ${bodyHtml}
      </div>
    `;
  }

  if (selected.kind === "turn") {
    const turn = (traj?.turns || []).find((t: any) => t.turnIndex === selected.turnIndex);
    if (!turn) return `<div class="card">${navBar}<div class="muted">Turn not found</div></div>`;
    const tKey = `turn-u:${curCid}:${turn.turnIndex}`;
    setTranslationSource(tKey, turn.userText || "");
    return `
      <div class="card">
        ${navBar}
        <div class="row" style="justify-content:space-between">
          <div class="row">
            <span class="tag user">User Input · Turn ${turn.turnIndex}</span>
            <span class="muted">${esc(shortTime(turn.createdAt))}</span>
            ${turn.mediaCount ? `<span class="pill accent">Media ×${turn.mediaCount}</span>` : ""}
          </div>
          <div class="row">
            <span class="pill">⏱️ ${fmtDur(turn.totalDurationMs)}</span>
            <span class="pill">${fmtTok(turn.totalTokens)} tok</span>
            <button class="btn xs" data-act="translate-turn" data-turn="${turn.turnIndex}">${icon("translate", 12)} Translate Turn Thoughts</button>
          </div>
        </div>
        <div class="reply-prose">${esc(turn.userText || "(Empty input)")}</div>
        ${
          hasEnglishContent(turn.userText)
            ? `<div class="row"><button class="btn xs" data-act="translate-item" data-tkey="${esc(tKey)}">${icon("translate", 11)} Translate User Input</button></div>${renderTranslationBlock(state, tKey, true)}`
            : ""
        }
      </div>
    `;
  }

  if (selected.kind === "ctx") {
    const turn = (traj?.turns || []).find((t: any) => t.turnIndex === selected.turnIndex);
    const ev = (turn?.events || []).find((e: any) => e.kind === "context" && e.stepIndex === selected.stepIndex);
    if (!ev) return `<div class="card">${navBar}<div class="muted">Context injection step not found</div></div>`;
    const cKey = `ctx:${curCid}:${ev.stepIndex}`;
    setTranslationSource(cKey, ev.preview || "");
    return `
      <div class="card">
        ${navBar}
        <div class="row" style="justify-content:space-between">
          <span class="tag ctx">${esc(ev.label || "System Injection")} · #${ev.stepIndex}</span>
          <div class="row">
            ${hasEnglishContent(ev.preview) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(cKey)}">${icon("translate", 11)} Translate</button>` : ""}
            ${ev.truncated ? `<button class="btn xs" data-act="step-full" data-step="${ev.stepIndex}">Read Full Text</button>` : ""}
          </div>
        </div>
        <pre class="code-block">${esc(ev.preview)}</pre>
        ${renderTranslationBlock(state, cKey)}
      </div>
    `;
  }

  if (selected.kind === "model") {
    const turn = (traj?.turns || []).find((t: any) => t.turnIndex === selected.turnIndex);
    const ps = (turn?.plannerSteps || []).find((p: any) => p.stepIndex === selected.stepIndex);
    if (!ps) return `<div class="card">${navBar}<div class="muted">Model reasoning step not found</div></div>`;
    const thinkKey = `think:${curCid}:${ps.stepIndex}`;
    const replyKey = `reply:${curCid}:${ps.stepIndex}`;
    if (ps.thinking) setTranslationSource(thinkKey, ps.thinking);
    if (ps.content) setTranslationSource(replyKey, ps.content);
    const srcText = timingBadgeText(ps.timingSource, state.uiLang);

    return `
      <div class="card">
        ${navBar}
        <div class="row" style="justify-content:space-between">
          <div class="row">
            <span class="tag assistant">Model Step · #${ps.stepIndex}</span>
            <span class="pill indigo mono">${esc(ps.model || "model")}</span>
            ${srcText ? `<span class="pill" title="Timing source">${esc(srcText)}</span>` : ""}
          </div>
          <div class="row">
            ${ps.durationMs ? `<span class="pill">⏱️ ${fmtDur(ps.durationMs)}</span>` : ""}
            ${ps.tokPerSec ? `<span class="pill emerald">${ps.tokPerSec} tok/s</span>` : ""}
            <span class="pill">${fmtTok(ps.inputTokens)} in / ${fmtTok(ps.outputTokens)} out</span>
          </div>
        </div>
        <div class="row">
          ${ps.thinking && hasEnglishContent(ps.thinking) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(thinkKey)}">${icon("translate", 11)} Translate Thinking</button>` : ""}
          ${ps.content && hasEnglishContent(ps.content) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(replyKey)}">${icon("translate", 11)} Translate Reply</button>` : ""}
          ${ps.truncated ? `<button class="btn xs" data-act="step-full" data-step="${ps.stepIndex}">Full Text</button>` : ""}
          <button class="btn xs" data-act="toggle-bm" data-turn="${turn.turnIndex}" data-step="${ps.stepIndex}" data-title="Turn ${turn.turnIndex} Model #${ps.stepIndex}" data-preview="${esc((ps.content || ps.thinking || "").slice(0, 140))}">${icon("bookmark", 11)} ${isBm(turn.turnIndex, ps.stepIndex) ? "Bookmarked" : "Bookmark"}</button>
          <button class="btn xs" data-act="bm-to-mem" data-turn="${turn.turnIndex}" data-step="${ps.stepIndex}" data-title="Turn ${turn.turnIndex} Takeaway" data-preview="${esc((ps.content || ps.thinking || "").slice(0, 320))}">${icon("memory", 11)} Propose to Memory</button>
        </div>
        ${
          ps.thinking
            ? `<div><div class="muted" style="font-size:11.5px;margin-bottom:3px">${icon("brain", 12)} Thinking</div><pre class="code-block">${esc(ps.thinking)}</pre>${renderTranslationBlock(state, thinkKey, true)}</div>`
            : ""
        }
        ${
          ps.content
            ? `<div><div class="muted" style="font-size:11.5px;margin-bottom:3px">Assistant Content</div><div class="reply-prose">${esc(ps.content)}</div>${renderTranslationBlock(state, replyKey)}</div>`
            : `<div class="muted">(This step directly invoked ${(ps.tools || []).length} tool call(s) with no text output)</div>`
        }
      </div>
    `;
  }

  if (selected.kind === "tool") {
    const turn = (traj?.turns || []).find((t: any) => t.turnIndex === selected.turnIndex);
    const toolEvs = (turn?.events || []).filter((e: any) => e.kind === "tool" && e.stepIndex === selected.stepIndex);
    const ev = toolEvs[selected.toolIdx] || toolEvs[0];
    const t = ev?.tool;
    if (!t) return `<div class="card">${navBar}<div class="muted">Tool call record not found</div></div>`;
    const outKey = `tool-out:${curCid}:${t.stepIndex}:${selected.toolIdx}`;
    if (t.outputPreview) setTranslationSource(outKey, t.outputPreview);
    const srcText = timingBadgeText(t.timingSource, state.uiLang);

    return `
      <div class="card">
        ${navBar}
        <div class="row" style="justify-content:space-between">
          <div class="row">
            <span class="tag ${t.status === "error" ? "error" : "tool"}">Tool Call · #${t.stepIndex}</span>
            <strong class="mono">${esc(t.toolName)}</strong>
            ${t.friendlySummary ? `<span class="muted">· ${esc(t.friendlySummary)}</span>` : ""}
          </div>
          <div class="row">
            ${t.durationMs ? `<span class="pill">⏱️ ${fmtDur(t.durationMs)}</span>` : ""}
            ${srcText ? `<span class="pill">${esc(srcText)}</span>` : ""}
            <span class="pill ${t.status === "error" ? "rose" : "emerald"}">${esc(t.status)}</span>
          </div>
        </div>
        <div class="row">
          ${t.subagentConvId ? `<button class="btn primary xs" data-act="conv-drill" data-cid="${esc(t.subagentConvId)}">${icon("orbit", 12)} Inspect Subagent Trace (${esc(t.subagentConvId.slice(0, 8))})</button>` : ""}
          ${t.outputPreview && hasEnglishContent(t.outputPreview) ? `<button class="btn xs" data-act="translate-item" data-tkey="${esc(outKey)}">${icon("translate", 11)} Translate Output</button>` : ""}
          ${t.truncated ? `<button class="btn xs" data-act="step-full" data-step="${t.stepIndex}">Full Text</button>` : ""}
          <button class="btn xs" data-act="toggle-bm" data-turn="${turn.turnIndex}" data-step="${t.stepIndex}" data-title="${esc(t.toolName)}" data-preview="${esc(t.argsPreview || t.outputPreview)}">${icon("bookmark", 11)} ${isBm(turn.turnIndex, t.stepIndex) ? "Bookmarked" : "Bookmark"}</button>
        </div>
        ${
          t.argsPreview
            ? `<div><div class="muted" style="font-size:11.5px;margin-bottom:3px">Arguments</div><pre class="code-block">${esc(t.argsPreview)}</pre></div>`
            : ""
        }
        ${
          t.outputPreview
            ? `<div><div class="muted" style="font-size:11.5px;margin-bottom:3px">Output</div><pre class="code-block">${esc(t.outputPreview)}</pre>${renderTranslationBlock(state, outKey, true)}</div>`
            : ""
        }
      </div>
    `;
  }

  return `<div class="card">${navBar}</div>`;
}

export function renderTraceTab(state: UIState): string {
  const bs = state.bootstrap;
  if (!bs) return `<div class="empty-state">${L(state.uiLang, "正在装载会话轨迹...", "Loading trajectory...")}</div>`;

  const traj = bs.trajectory;
  if (!traj) {
    return `
      <div class="card empty-state">
        <strong>${icon("trace", 16)} ${L(state.uiLang, "当前会话尚无可读轨迹", "No trajectory found for current session")}</strong>
        <div class="muted" style="margin-top:6px">
          ${L(state.uiLang, "请切换到已产生对话的会话（工作区：", "Switch to an active conversation (Workspace: ")}${esc(bs.activeWorkspacePath || "Unrecognized")}${L(state.uiLang, "），或点击顶栏会话胶囊选择历史会话。", ").")}
        </div>
      </div>
    `;
  }

  const navOrder = buildNavOrder(traj);
  let selected: SelectedTraceItem = state.selectedTraceItem || { kind: "init" };
  if (!navOrder.some((n) => sameSelection(selected, n.item))) {
    selected = { kind: "init" };
  }

  const turns: any[] = traj.turns || [];
  const q = state.traceSearch.trim().toLowerCase();
  const filteredTurns = q
    ? turns.filter((t) => JSON.stringify(t).toLowerCase().includes(q))
    : turns;

  const span = Math.max(traj.timelineSpanMs || 1, 1);
  const swimLanes: Array<"input" | "model" | "tool"> = ["input", "model", "tool"];
  const laneLabels = { input: "Input", model: "Model", tool: "Tool" };
  const swimHtml = swimLanes
    .map((lane) => {
      const blocks = (traj.swimlanes || [])
        .filter((s: any) => s.lane === lane)
        .map((s: any) => {
          const leftPct = Math.min(98, (s.offsetMs / span) * 100);
          const wPct = Math.max(1.2, Math.min(100 - leftPct, (s.durationMs / span) * 100));
          const cls = s.status === "error" ? "error" : lane;
          const act = lane === "input" ? "select-trace-turn" : lane === "model" ? "select-trace-model" : "select-trace-tool";
          return `<div class="swim-block ${cls}" style="left:${leftPct.toFixed(2)}%;width:${wPct.toFixed(2)}%" data-act="${act}" data-turn="${s.turnIndex}" data-step="${s.stepIndex}" data-tidx="0" title="${esc(s.label)} · ${fmtDur(s.durationMs)}"></div>`;
        })
        .join("");
      return `<div class="swimlane-row"><div class="swimlane-label">${laneLabels[lane]}</div><div class="swimlane-track">${blocks}</div></div>`;
    })
    .join("");

  const rules: NativeRulesInspection | null = bs.nativeRules || null;
  const initSelected = selected.kind === "init";
  const snap = traj.initialContextSnapshot || {};

  const turnListHtml = filteredTurns
    .map((turn, idx) => {
      const defaultOpen = idx === filteredTurns.length - 1 || Boolean(q);
      const isExpanded =
        state.expandedTurns[turn.turnIndex] !== undefined
          ? state.expandedTurns[turn.turnIndex]
          : defaultOpen;
      const events: any[] = turn.events || [];
      const seenToolStep = new Map<number, number>();
      const stepsHtml = isExpanded
        ? `<div class="turn-steps-list">
            ${events
              .map((ev) => {
                if (ev.kind === "context") {
                  const sel = sameSelection(selected, {
                    kind: "ctx",
                    turnIndex: turn.turnIndex,
                    stepIndex: ev.stepIndex,
                  });
                  return `
                    <button class="trace-step-item ${sel ? "selected" : ""}" data-act="select-trace-ctx" data-turn="${turn.turnIndex}" data-step="${ev.stepIndex}">
                      <span class="row" style="gap:5px;min-width:0"><span class="tag ctx">Inject</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(ev.label)}</span></span>
                      <span class="muted mono">#${ev.stepIndex}</span>
                    </button>
                  `;
                }
                if (ev.kind === "model") {
                  const sel = sameSelection(selected, {
                    kind: "model",
                    turnIndex: turn.turnIndex,
                    stepIndex: ev.stepIndex,
                  });
                  return `
                    <button class="trace-step-item ${sel ? "selected" : ""}" data-act="select-trace-model" data-turn="${turn.turnIndex}" data-step="${ev.stepIndex}">
                      <span class="row" style="gap:5px;min-width:0"><span class="tag assistant">Model</span><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(ev.phaseLabel || "Reasoning")}</span></span>
                      <span class="muted mono">${ev.step?.durationMs ? fmtDur(ev.step.durationMs) : `#${ev.stepIndex}`}</span>
                    </button>
                  `;
                }
                const toolIdx = seenToolStep.get(ev.stepIndex) || 0;
                seenToolStep.set(ev.stepIndex, toolIdx + 1);
                const t = ev.tool;
                const sel = sameSelection(selected, {
                  kind: "tool",
                  turnIndex: turn.turnIndex,
                  stepIndex: ev.stepIndex,
                  toolIdx,
                });
                return `
                  <button class="trace-step-item ${sel ? "selected" : ""}" data-act="select-trace-tool" data-turn="${turn.turnIndex}" data-step="${ev.stepIndex}" data-tidx="${toolIdx}">
                    <span class="row" style="gap:5px;min-width:0"><span class="tag ${t?.status === "error" ? "error" : "tool"}">Tool</span><strong class="mono" style="font-size:11.5px">${esc(t?.toolName || "tool")}</strong><span class="muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t?.friendlySummary || "")}</span></span>
                    <span class="muted mono">${t?.durationMs ? fmtDur(t.durationMs) : `#${ev.stepIndex}`}</span>
                  </button>
                `;
              })
              .join("")}
          </div>`
        : "";

      const turnSelected = sameSelection(selected, { kind: "turn", turnIndex: turn.turnIndex });
      return `
        <div class="turn-accordion">
          <div class="turn-head ${turnSelected ? "selected" : ""}" data-act="toggle-turn" data-turn="${turn.turnIndex}">
            <div style="min-width:0;flex:1">
              <div class="row" style="gap:6px">
                <span class="pill accent">#${turn.turnIndex}</span>
                <span class="muted">${esc(shortTime(turn.createdAt))}</span>
                ${turn.mediaCount ? `<span class="pill">Img×${turn.mediaCount}</span>` : ""}
              </div>
              <div style="font-size:12.2px;font-weight:550;margin-top:3px;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical">${esc(turn.userText || "(Empty user input)")}</div>
            </div>
            <div style="text-align:right;flex-shrink:0">
              <div class="muted mono" style="font-size:11px">${fmtDur(turn.totalDurationMs)}</div>
              <div class="muted" style="font-size:10.5px">${(turn.plannerSteps || []).length} steps · ${isExpanded ? "▾" : "▸"}</div>
            </div>
          </div>
          ${stepsHtml}
        </div>
      `;
    })
    .join("");

  return `
    ${
      state.convStack.length > 0
        ? `<div class="card elevated"><div class="card-header"><span class="pill indigo">${icon("orbit", 12)} Inspecting Subagent Trace (${esc(traj.conversationId?.slice(0, 8))})</span><button class="btn sm" data-act="conv-back">← Back to Parent</button></div></div>`
        : ""
    }

    <div class="grid-kpi">
      <div class="kpi-tile sky"><div class="kpi-label">${icon("live", 12)} Duration</div><div class="kpi-val">${fmtDur(traj.totalDurationMs)}</div></div>
      <div class="kpi-tile indigo"><div class="kpi-label">${icon("spark", 12)} Cache Hit</div><div class="kpi-val">${Math.round(Number(traj.avgCacheHitRate || 0) * 100)}%</div></div>
      <div class="kpi-tile amber"><div class="kpi-label">${icon("brain", 12)} Tokens (Cached)</div><div class="kpi-val">${fmtTok(traj.totalInputTokens)} <span class="muted" style="font-size:11px">(${fmtTok(traj.totalCacheReadTokens)})</span></div></div>
      <div class="kpi-tile emerald"><div class="kpi-label">${icon("terminal", 12)} Turns · Tools</div><div class="kpi-val">${traj.turnCount} / ${traj.toolCallCount}</div></div>
    </div>

    <div class="swimlane-box">
      <div class="card-header">
        <span style="font-size:12px;font-weight:600">${icon("trace", 13)} 3-Lane Timeline (${fmtDur(traj.timelineSpanMs)})</span>
        <div class="row">
          <input class="input" id="trace-search-input" placeholder="Filter turns, thinking, tools..." value="${esc(state.traceSearch)}" style="width:190px;padding:3.5px 8px" />
          <button class="btn xs" data-act="trace-expand-all">Expand All</button>
          <button class="btn xs" data-act="trace-collapse-all">Collapse All</button>
        </div>
      </div>
      ${swimHtml}
    </div>

    <div class="trace-workspace">
      <div class="trace-list-col">
        <button class="init-snapshot-row ${initSelected ? "selected" : ""}" data-act="select-trace-init">
          <div class="row" style="justify-content:space-between;width:100%">
            <span class="row" style="gap:5px">${icon("sliders", 13)} <strong>Line-0 Initial Context Snapshot</strong></span>
            ${rules ? `<span class="pill ${rules.overBudget ? "rose" : "accent"}">${rules.budgetPct}% Rule Budget</span>` : ""}
          </div>
          <div class="muted" style="font-size:11.5px">
            System ${(snap.systemMessages || []).length} · Native Rules ${(rules?.projectRules.length || 0) + (rules?.globalRules.length || 0)} · Tools ${(snap.distinctTools || []).length}
          </div>
        </button>
        ${turnListHtml || `<div class="empty-state">No matching turns</div>`}
      </div>
      <div class="trace-detail-col">
        ${renderDetailInspector(state, traj, bs, navOrder, selected)}
      </div>
    </div>
  `;
}
