import { type UITodo, type UIState, esc } from "./helpers";
import { icon } from "./icons";

const QUAD_META: Array<{ id: "q1" | "q2" | "q3" | "q4"; title: string; badge: string }> = [
  { id: "q1", title: "Urgent & Important (Q1)", badge: "rose" },
  { id: "q2", title: "Important, Not Urgent (Q2)", badge: "emerald" },
  { id: "q3", title: "Urgent, Not Important (Q3)", badge: "amber" },
  { id: "q4", title: "Backlog & Watch (Q4)", badge: "accent" },
];

function renderTodoItem(t: UITodo, archived = false): string {
  const statusMap: Record<string, string> = {
    pending: "Pending",
    doing: "In Progress",
    done: "Done",
    blocked: "Blocked",
    cancelled: "Cancelled",
  };
  return `
    <div class="skill-row">
      <div class="row" style="justify-content:space-between">
        <div class="row">
          <span class="pill mono">${esc(t.id)}</span>
          ${t.due ? `<span class="pill amber">Due ${esc(t.due)}</span>` : ""}
          ${t.originalTrack ? `<span class="pill">${esc(t.originalTrack)}</span>` : ""}
        </div>
        <div class="row">
          ${
            !archived
              ? `<select class="select" data-act="todo-status" data-id="${esc(t.id)}" style="padding:2px 6px;font-size:11px">
                  ${Object.entries(statusMap)
                    .map(([k, v]) => `<option value="${k}" ${t.status === k ? "selected" : ""}>${v}</option>`)
                    .join("")}
                </select>`
              : `<span class="pill emerald">${t.doneAt ? `Done at ${esc(t.doneAt)}` : "Archived"}</span>`
          }
          <button class="btn xs danger" data-act="todo-del" data-id="${esc(t.id)}">${icon("trash", 11)}</button>
        </div>
      </div>
      <div style="font-size:12.4px">${esc(t.text)}</div>
    </div>
  `;
}

export function renderTodosTab(state: UIState): string {
  const bs = state.bootstrap;
  if (!bs) return `<div class="empty-state">Loading...</div>`;

  const todosObj = bs.todos || {};
  const list: UITodo[] = todosObj[state.todoTrack] || [];
  const counts = {
    project: (todosObj.project || []).length,
    work: (todosObj.work || []).length,
    life: (todosObj.life || []).length,
    daily: (todosObj.daily || []).length,
    archive: (todosObj.archive || []).length,
  };

  let bodyHtml = "";
  if (state.todoView === "quadrant" && state.todoTrack !== "archive") {
    bodyHtml = `
      <div class="grid-quad">
        ${QUAD_META.map((q) => {
          const items = list.filter((t) => (t.quadrant || "q2") === q.id);
          return `
            <div class="card">
              <div class="card-header">
                <strong style="font-size:12.5px">${esc(q.title)}</strong>
                <span class="pill ${q.badge}">${items.length}</span>
              </div>
              ${items.length > 0 ? items.map((t) => renderTodoItem(t)).join("") : `<div class="muted">None</div>`}
            </div>
          `;
        }).join("")}
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="card">
        ${list.length > 0 ? list.map((t) => renderTodoItem(t, state.todoTrack === "archive")).join("") : `<div class="empty-state">No todos in this track</div>`}
      </div>
    `;
  }

  return `
    <div class="card">
      <div class="card-header">
        <div class="subtabs">
          <button class="subtab-btn ${state.todoTrack === "project" ? "active" : ""}" data-act="todo-track" data-track="project">Project (${counts.project})</button>
          <button class="subtab-btn ${state.todoTrack === "work" ? "active" : ""}" data-act="todo-track" data-track="work">Work (${counts.work})</button>
          <button class="subtab-btn ${state.todoTrack === "daily" ? "active" : ""}" data-act="todo-track" data-track="daily">Daily (${counts.daily})</button>
          <button class="subtab-btn ${state.todoTrack === "life" ? "active" : ""}" data-act="todo-track" data-track="life">Personal (${counts.life})</button>
          <button class="subtab-btn ${state.todoTrack === "archive" ? "active" : ""}" data-act="todo-track" data-track="archive">Archived (${counts.archive})</button>
        </div>
        <div class="row">
          <button class="btn xs ${state.todoView === "quadrant" ? "primary" : ""}" data-act="todo-view" data-view="quadrant">Quadrants</button>
          <button class="btn xs ${state.todoView === "list" ? "primary" : ""}" data-act="todo-view" data-view="list">List</button>
        </div>
      </div>
      ${
        state.todoTrack !== "archive"
          ? `<div class="row">
               <input class="input grow" id="todo-add-text" placeholder="Add persistent cross-session todo (isolated per project)..." />
               <select class="select" id="todo-add-quad">
                 <option value="q1">Q1 Urgent & Important</option>
                 <option value="q2" selected>Q2 Important</option>
                 <option value="q3">Q3 Urgent</option>
                 <option value="q4">Q4 Watch</option>
               </select>
               <input class="input" type="date" id="todo-add-due" />
               <button class="btn primary sm" data-act="todo-add">${icon("plus", 12)} Add</button>
             </div>`
          : ""
      }
    </div>
    ${bodyHtml}
  `;
}
