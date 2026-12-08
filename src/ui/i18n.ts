export type Lang = "zh" | "en";

export function L(lang: Lang, zh: string, en: string): string {
  return lang === "en" ? en : zh;
}

/**
 * Returns true when text contains enough English prose to make a Chinese translation button useful.
 */
export function hasEnglishContent(text: string | null | undefined): boolean {
  if (!text) return false;
  const asciiLetters = (text.match(/[A-Za-z]/g) || []).length;
  const cjkChars = (text.match(/[\u4e00-\u9fa5]/g) || []).length;
  return asciiLetters >= 18 && asciiLetters > cjkChars * 1.4;
}

/**
 * Offline fast Chinese glosses for common built-in / plugin skills.
 * Full SKILL.md translation is available on demand via app_translate_text.
 */
export const BUILTIN_SKILL_ZH_GLOSS: Record<string, string> = {
  "memory-harness": "Manage 5-track project-isolated/global memory, suggestion approval queue, native rules, cross-session todos, and live trajectory inspector.",
  "agy-customizations": "Complete reference for the Antigravity customization system (Skills, Rules, Plugins, Hooks, and MCP Server precedence & discovery).",
  "antigravity_guide": "Official quick reference for Google Antigravity IDE / CLI / Python SDK and custom configurations.",
  "run-workflow": "Multi-agent orchestration guide for writing Python concurrent pipeline scripts (agent / parallel / pipeline / phase) with run_workflow.",
  "conversations": "List, rename, archive, pin, or start Antigravity conversations over the local HTTP+JSON API.",
  "plugin": "Manage or package Antigravity plugins (bundling Skills, Agents, Rules, Hooks, and MCP).",
  "automation": "Interactively design and create scheduled background automation checks or reminders (/automation).",
  "generative_ui": "Render interactive HTML charts, data visualizations, and educational panels inline or as standalone artifacts.",
  "mcp-app-development": "Develop, theme, and package Antigravity MCP App plugins with standalone interactive UI panels.",
  "ui-plugin-navigation": "Discover matching sidebar plugin panels for the current task and surface a one-click pill in chat.",
  "context-monitor": "Open or query live context window usage, prompt cache hit rate, cumulative tokens, and generation speed.",
  "cua-desktop": "Script-first, zero-screenshot UIA-prioritized desktop and authenticated browser automation for Windows / macOS / Linux.",
  "github": "Zero-plaintext-token proxy for managing GitHub repositories, Issues, PRs, Releases, Actions, and four-tier safety guards.",
  "workspace-memory": "Audit and sync multi-plugin workspace indexes and WORKSPACE_MEMORY.md ledgers with consistency checks.",
  "ssh-servers": "Standard SSH routing and job inspection guide for connecting to lab GPU servers and public VPS hosts.",
  "deep-research": "Multi-perspective research workflow using concurrent subagents for broad discovery and cross-verification.",
};
