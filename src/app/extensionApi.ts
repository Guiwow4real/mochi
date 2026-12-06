/**
 * Extensions are the three things the agent inherits from the machine: skill folders,
 * MCP servers and rule files. The page only edits the same files the CLI reads; there is
 * no second registry.
 */
import { invoke } from '@tauri-apps/api/core'

export type ExtensionSkill = { name: string; source: string; path: string; enabled: boolean }
export type ExtensionMcp = { name: string; kind: string; enabled: boolean }
export type ExtensionRule = { name: string; path: string; scope: string; enabled: boolean }

export type ExtensionsReport = {
  skills: ExtensionSkill[]
  mcp: ExtensionMcp[]
  rules: ExtensionRule[]
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
export const isDesktop = isTauri

function makeDemo(): ExtensionsReport {
  const skill = (name: string, source: string, enabled = true): ExtensionSkill => ({
    name,
    source,
    path: `~/.omp/agent/${source}${enabled ? '' : '-disabled'}/${name}`,
    enabled,
  })
  return {
    skills: [
      skill('ui-motion-design', 'skills'),
      skill('design-system', 'skills'),
      skill('code-style', 'skills'),
      skill('review-animations', 'skills'),
      skill('prototype', 'skills'),
      skill('playwright', 'managed-skills'),
      skill('security-review', 'managed-skills'),
      skill('git-debug', 'managed-skills'),
      skill('legacy-webpack', 'skills', false),
    ],
    mcp: [
      { name: 'cn-scraper', kind: 'stdio', enabled: true },
      { name: 'exa', kind: 'http', enabled: true },
      { name: 'slay-the-spire', kind: 'http', enabled: true },
      { name: 'sts-referee', kind: 'stdio', enabled: false },
    ],
    rules: [
      { name: 'AGENTS.md', path: 'D:/mochi/AGENTS.md', scope: 'project', enabled: true },
      { name: 'RULES.md', path: '~/.omp/agent/RULES.md', scope: 'agent', enabled: true },
      { name: 'CLAUDE.md', path: 'D:/mochi/CLAUDE.md', scope: 'project', enabled: false },
    ],
  }
}

let demoState: ExtensionsReport | null = null

function currentDemo(): ExtensionsReport {
  if (!demoState) demoState = makeDemo()
  return demoState
}

function cloneDemo(): ExtensionsReport {
  return JSON.parse(JSON.stringify(currentDemo())) as ExtensionsReport
}

export function demoExtensions(): ExtensionsReport {
  return cloneDemo()
}

export async function readExtensions(cwd: string): Promise<ExtensionsReport> {
  if (!isTauri) return cloneDemo()
  return invoke<ExtensionsReport>('extensions_scan', { cwd })
}

export async function toggleExtension(input: {
  kind: 'skill' | 'mcp' | 'rule'
  name?: string
  path?: string
  source?: string
  enabled: boolean
}): Promise<void> {
  if (!isTauri) {
    const state = currentDemo()
    if (input.kind === 'skill') {
      const skill = state.skills.find((entry) => entry.source === input.source && entry.name === input.name)
      if (skill) {
        skill.enabled = input.enabled
        skill.path = `~/.omp/agent/${skill.source}${input.enabled ? '' : '-disabled'}/${skill.name}`
      }
    } else if (input.kind === 'mcp') {
      const server = state.mcp.find((entry) => entry.name === input.name)
      if (server) server.enabled = input.enabled
    } else {
      const rule = state.rules.find((entry) => entry.path === input.path)
      if (rule) {
        rule.enabled = input.enabled
        rule.path = input.enabled ? rule.path.replace(/\.disabled$/, '') : `${rule.path}.disabled`
      }
    }
    return
  }
  await invoke('extension_toggle', {
    kind: input.kind,
    name: input.name,
    path: input.path,
    source: input.source,
    enabled: input.enabled,
  })
}

export async function readExtension(input: {
  kind: 'skill' | 'mcp' | 'rule'
  path?: string
  name?: string
}): Promise<string> {
  if (!isTauri) {
    if (input.kind === 'mcp') {
      return JSON.stringify({ type: 'stdio', command: '', args: [], env: {} }, null, 2)
    }
    return input.kind === 'skill'
      ? `# ${input.name ?? 'skill'}\n\nDescribe when the agent should use this skill.\n`
      : `# ${input.name ?? 'rules'}\n\n`
  }
  return invoke<string>('extension_read', {
    kind: input.kind,
    path: input.path,
    name: input.name,
  })
}

export type ExtensionDraft = {
  kind: 'skill' | 'mcp' | 'rule'
  name: string
  content: string
  path?: string
  source?: string
  scope?: string
  create: boolean
}

export async function saveExtension(cwd: string, draft: ExtensionDraft): Promise<void> {
  if (!isTauri) {
    const state = currentDemo()
    if (draft.kind === 'skill') {
      const existing = state.skills.find(
        (entry) => entry.name === draft.name && entry.source === (draft.source ?? 'skills'),
      )
      if (existing) existing.enabled = true
      else
        state.skills.push({
          name: draft.name,
          source: draft.source ?? 'skills',
          path: `~/.omp/agent/${draft.source ?? 'skills'}/${draft.name}`,
          enabled: true,
        })
    } else if (draft.kind === 'mcp') {
      const existing = state.mcp.find((entry) => entry.name === draft.name)
      if (existing) existing.enabled = true
      else state.mcp.push({ name: draft.name, kind: 'stdio', enabled: true })
    } else {
      const existing = state.rules.find((entry) => entry.path === draft.path)
      if (existing) existing.enabled = true
      else
        state.rules.push({
          name: draft.name,
          path: `${draft.scope === 'agent' ? '~/.omp/agent' : cwd}/${draft.name}`,
          scope: draft.scope ?? 'project',
          enabled: true,
        })
    }
    return
  }
  await invoke('extension_save', { cwd, draft })
}

export async function deleteExtension(input: {
  kind: 'skill' | 'mcp' | 'rule'
  path?: string
  name?: string
}): Promise<void> {
  if (!isTauri) {
    const state = currentDemo()
    if (input.kind === 'skill') {
      state.skills = state.skills.filter((entry) => entry.path !== input.path)
    } else if (input.kind === 'mcp') {
      state.mcp = state.mcp.filter((entry) => entry.name !== input.name)
    } else {
      state.rules = state.rules.filter((entry) => entry.path !== input.path)
    }
    return
  }
  await invoke('extension_delete', {
    kind: input.kind,
    path: input.path,
    name: input.name,
  })
}
