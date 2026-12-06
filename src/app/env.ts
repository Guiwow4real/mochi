/**
 * Environment probe for the start page. The Tauri command is read-only (file reads and
 * `<tool> --version`); the browser fallback mirrors a plausible local setup so the UI can be
 * developed without the desktop shell.
 */
import { invoke } from '@tauri-apps/api/core'

export type EnvItem = { name: string; detail?: string }
export type ToolInfo = { name: string; available: boolean; version: string }
export type AgentInfo = { name: string; loggedIn: boolean }

export type EnvReport = {
  cwd: string
  elapsedMs: number
  git: { repo: boolean; branch: string; dirty: number }
  rules: EnvItem[]
  skills: EnvItem[]
  mcp: EnvItem[]
  tools: ToolInfo[]
  agents: AgentInfo[]
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export function demoEnv(cwd: string): EnvReport {
  return {
    cwd,
    elapsedMs: 1652,
    git: { repo: true, branch: 'main', dirty: 3 },
    rules: [
      { name: 'AGENTS.md', detail: 'workspace' },
      { name: 'RULES.md', detail: '~/.omp/agent' },
    ],
    skills: [
      { name: 'ui-motion-design' },
      { name: 'design-system' },
      { name: 'code-style' },
      { name: 'review-animations' },
      { name: 'prototype' },
      { name: 'pick-ui-library' },
      { name: 'apple-design' },
      { name: 'ui-ux-pro-max' },
      { name: 'brand' },
      { name: 'design' },
      { name: 'slides' },
      { name: 'banner-design' },
    ],
    mcp: [
      { name: 'cn-scraper', detail: 'stdio' },
      { name: 'exa', detail: 'http' },
      { name: 'slay-the-spire', detail: 'http' },
      { name: 'sts-referee', detail: 'stdio' },
    ],
    tools: [
      { name: 'git', available: true, version: 'git version 2.51' },
      { name: 'node', available: true, version: 'v24.0.0' },
      { name: 'npm', available: true, version: '11.0.0' },
      { name: 'bun', available: true, version: '1.3.0' },
      { name: 'python', available: true, version: 'Python 3.14' },
      { name: 'cargo', available: true, version: 'cargo 1.91' },
      { name: 'rg', available: true, version: 'ripgrep 15.0' },
      { name: 'docker', available: false, version: '' },
    ],
    agents: [
      { name: 'omp', loggedIn: true },
      { name: 'claude', loggedIn: true },
      { name: 'codex', loggedIn: true },
      { name: 'gemini', loggedIn: false },
    ],
  }
}

export async function readEnvironment(cwd: string): Promise<EnvReport> {
  if (!isTauri) return demoEnv(cwd)
  return invoke<EnvReport>('env_scan', { cwd })
}
