# Memory Harness Companion Rules

1. **Project Isolation vs Global Shared Memory (`memory` tool)**:
   - At `SessionStart`, Memory Harness injects `USER.md` (developer habits), `MEMORY.md` (global cross-project knowledge), current-branch `KEY.md` (project-isolated architecture/rules stored without polluting git), and a compact summary of recent `PROJECT_LOG.md` progress + high-priority todos.
   - **Never mix project memories**: Route `memory(action="propose", ...)` strictly by scope:
     - `key` (**Project-Isolated**): Repo-specific architecture, ports, build commands, branch workarounds (`branches: [...]`).
     - `memory` (**Global Shared**): Cross-project OS/runtime/environment knowledge.
     - `user` (**Developer Profile**): Personal formatting, language, and workflow preferences.
   - Call `memory(action="list", target="project"|"daily"|"key")` before guessing prior work in a repo; let the `Stop` hook auto-journal routine turn progress with zero extra tokens, or call `memory(action="add", target="project")` for major milestones.

2. **Project ⇄ Global Skills (`skill_manage` tool)**:
   - Propose repo-specific procedures with `targetScope="project"` (`.agents/skills/<name>`) and reusable cross-project workflows with `targetScope="global"` (`~/.gemini/config/skills/<name>`). Always read (`skill_manage(action="read", name="...")`) before `patch`.

3. **Persistent Cross-Session Todos (`dtodo` tool)**:
   - Check `dtodo(action="list")` when resuming ongoing work; write explicit user tasks directly via `dtodo(action="add")` and queue agent-discovered follow-ups via `memory(action="propose", target="todo-project"|"todo-work")`.
