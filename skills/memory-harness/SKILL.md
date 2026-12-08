---
name: memory-harness
description: >-
  Manage Antigravity project-isolated & global 5-track memory, native rules,
  project/global skills, cross-session todos, and live session-following
  trajectory inspection with built-in Chinese translation.
---

# Memory Harness Workflow Guide

Use this skill when the user asks to open the Memory Harness workbench, inspect current-session trajectory/rules/reasoning, remember project or global conventions, create/promote/fork skills between project and global scopes, or manage persistent todos.

## 1. Opening the Workbench

- Call `open_memory_harness` with `{}` (or `{ "tab": "trace" | "skills" | "memory" | "todos" | "settings" }`).
- In Antigravity, `open_memory_harness` opens in the right-hand Auxiliary Pane (`aux_pane`) and can also be launched full-page from the left sidebar (`Memory Harness`).

## 2. Project-Isolated vs Global 5-Track Memory (`memory` tool)

| Track | Scope & Isolation | Injection Policy | Write Policy |
| :--- | :--- | :--- | :--- |
| `key` | **Project + Git Branch isolated** (clean storage, zero git noise) | Pinned at `SessionStart` (branch-filtered) | `propose` -> Approval (or export to `.agents/rules`) |
| `memory` | **Global shared knowledge** across all projects | Pinned at `SessionStart` | `propose` -> Approval (or export to `~/.gemini/config/rules`) |
| `user` | **Developer profile & habits** across all projects | Pinned at `SessionStart` | `propose` -> Approval |
| `project` | Per-project turn work log (`PROJECT_LOG.md`) | Recent 3 at `SessionStart` + on-demand `list` | Auto-journaled by `Stop` hook (0 tokens) |
| `daily` | Daily cross-project log | On-demand (`memory list`) | Auto-journaled by `Stop` hook (0 tokens) |

Always attach a concise 1-line `summary` when calling `memory(action="propose")` so `SessionStart` snapshots stay compact and preserve prompt cache.

## 3. Project ⇄ Global Skill Lifecycle (`skill_manage` tool)

1. Choose `targetScope: "project"` for repo-specific workflows (`.agents/skills/<name>/SKILL.md`), or `"global"` for universal cross-project workflows (`~/.gemini/config/skills/<name>/SKILL.md`).
2. Users can create skills directly, edit subfiles (`scripts/`, `references/`), toggle enabled state, promote/demote between project and global, or fork builtin/plugin skills inside the **Skills** tab.
3. Use lowercase kebab-case skill names (e.g., `release-checklist`, `api-contract-audit`).
4. Always call `skill_manage(action="read", name="...")` before `patch`.
