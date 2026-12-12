import { invoke } from '@tauri-apps/api/core'

export type SessionMetrics = {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
  totalCost: number
  lastPromptTokens: number | null
  model: string | null
  title: string | null
  cwd: string | null
  turnCount: number
}

export type SessionConfig = {
  model: string | null
  thinking: string | null
}

export type GitFileStatus = {
  path: string
  status: string
  staged: boolean
  added: number
  deleted: number
}

export type GitWorkspace = {
  repo: boolean
  branch: string
  root: string
  files: GitFileStatus[]
}

export type WorkspaceEntry = {
  name: string
  path: string
  isDir: boolean
  size: number
}

export type FilePreview = {
  path: string
  content: string
  size: number
  lines: number
  truncated: boolean
  binary: boolean
}

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export function formatTokens(count: number): string {
  if (!Number.isFinite(count) || count <= 0) return '0'
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 1 : 2)}M`
  if (count >= 1_000) return `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}k`
  return `${Math.round(count)}`
}

export function formatCost(amount: number, currency = 'USD'): string {
  const symbol = currency === 'USD' ? '$' : `${currency} `
  if (!Number.isFinite(amount) || amount <= 0) return `${symbol}0.00`
  if (amount < 0.01) return `${symbol}${amount.toFixed(4)}`
  if (amount < 1) return `${symbol}${amount.toFixed(3)}`
  return `${symbol}${amount.toFixed(2)}`
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

export function inferContextWindow(model: string, used = 0): number | null {
  const name = model.toLowerCase()
  if (!name) return null
  if (name.includes('gemini')) return 1_000_000
  if (name.includes('claude')) return used > 200_000 ? 1_000_000 : 200_000
  if (name.includes('gpt-4.1')) return 1_000_000
  if (name.includes('gpt-5')) return 400_000
  if (name.includes('o3') || name.includes('o4')) return 200_000
  if (name.includes('deepseek')) return used > 128_000 ? 1_000_000 : 128_000
  if (name.includes('gpt-4o') || name.includes('qwen') || name.includes('glm')) return 128_000
  return null
}

export function cacheHitPercent(metrics: SessionMetrics | null): number | null {
  if (!metrics) return null
  const denom = metrics.inputTokens + metrics.cacheReadTokens
  if (denom <= 0) return null
  return Math.round((metrics.cacheReadTokens / denom) * 1000) / 10
}

function demoMetrics(cwd: string): SessionMetrics {
  return {
    inputTokens: 18_420,
    outputTokens: 6_310,
    cacheReadTokens: 312_800,
    cacheWriteTokens: 4_200,
    totalCost: 0.0842,
    lastPromptTokens: 118_400,
    model: 'anthropic/claude-sonnet-4.5',
    title: 'Session Inspector & Workspace Polish',
    cwd,
    turnCount: 6,
  }
}

function demoGitWorkspace(cwd: string): GitWorkspace {
  return {
    repo: true,
    branch: 'main',
    root: cwd || 'D:/mochi',
    files: [
      { path: 'src/app/Workspace.tsx', status: 'M', staged: false, added: 42, deleted: 18 },
      { path: 'src/app/SessionInspector.tsx', status: '?', staged: false, added: 210, deleted: 0 },
      { path: 'src/design/workspace.css', status: 'M', staged: true, added: 68, deleted: 9 },
    ],
  }
}

function demoGitDiff(file: string): string {
  return [
    `diff --git a/${file} b/${file}`,
    `index 81f4a20..c3d9b12 100644`,
    `--- a/${file}`,
    `+++ b/${file}`,
    `@@ -515,8 +515,12 @@`,
    ` .side {`,
    `-  width: 18.75rem;`,
    `+  width: 21.5rem;`,
    `   flex: none;`,
    `   border-left: 1px solid var(--line);`,
    `   background: var(--surface);`,
    `+  display: flex;`,
    `+  flex-direction: column;`,
    ` }`,
  ].join('\n')
}

function demoWorkspaceFiles(dir = ''): WorkspaceEntry[] {
  if (dir === 'src') {
    return [
      { name: 'app', path: 'src/app', isDir: true, size: 0 },
      { name: 'design', path: 'src/design', isDir: true, size: 0 },
      { name: 'main.tsx', path: 'src/main.tsx', isDir: false, size: 2840 },
    ]
  }
  if (dir === 'src/app') {
    return [
      { name: 'SessionInspector.tsx', path: 'src/app/SessionInspector.tsx', isDir: false, size: 8420 },
      { name: 'Shell.tsx', path: 'src/app/Shell.tsx', isDir: false, size: 24100 },
      { name: 'Workspace.tsx', path: 'src/app/Workspace.tsx', isDir: false, size: 84200 },
    ]
  }
  return [
    { name: 'src', path: 'src', isDir: true, size: 0 },
    { name: 'src-tauri', path: 'src-tauri', isDir: true, size: 0 },
    { name: 'package.json', path: 'package.json', isDir: false, size: 1240 },
    { name: 'README.md', path: 'README.md', isDir: false, size: 4610 },
  ]
}

function demoReadFile(path: string): FilePreview {
  // Markdown gets markdown, so the browser demo can be used to check the preview/source switch.
  const markdown = /\.(md|markdown|mdx)$/i.test(path)
  const sample = markdown
    ? [
        `# ${path.split(/[\\/]/).pop()}`,
        '',
        'Read-only browser preview. The desktop build reads the file through the host.',
        '',
        '- rows come from `workspace_files`',
        '- content comes from `workspace_read_file`',
        '',
        '```ts',
        "const preview = await readWorkspaceFile(cwd, path)",
        '```',
      ].join('\n')
    : [
        `// Preview of ${path}`,
        `import { h } from 'preact'`,
        `import { useEffect, useState } from 'preact/hooks'`,
        ``,
        `export function InspectorPreview() {`,
        `  const [ready, setReady] = useState(true)`,
        `  useEffect(() => setReady(true), [])`,
        `  return ready ? 'ok' : 'loading'`,
        `}`,
      ].join('\n')
  return {
    path,
    content: sample,
    size: sample.length,
    lines: sample.split('\n').length,
    truncated: false,
    binary: false,
  }
}

export async function readSessionMetrics(path: string | undefined, cwd: string): Promise<SessionMetrics | null> {
  if (!isTauri) return demoMetrics(cwd)
  if (!path) return null
  return invoke<SessionMetrics>('session_metrics', { path })
}

export async function readSessionConfig(path: string | undefined): Promise<SessionConfig | null> {
  if (!isTauri || !path) return null
  return invoke<SessionConfig>('session_config', { path })
}

export async function readGitWorkspace(cwd: string): Promise<GitWorkspace> {
  if (!isTauri) return demoGitWorkspace(cwd)
  if (!cwd) return { repo: false, branch: '', root: '', files: [] }
  return invoke<GitWorkspace>('git_workspace', { cwd })
}

export async function readGitFileDiff(cwd: string, file: string): Promise<string> {
  if (!isTauri) return demoGitDiff(file)
  return invoke<string>('git_file_diff', { cwd, file })
}

export async function listWorkspaceFiles(cwd: string, dir = ''): Promise<WorkspaceEntry[]> {
  if (!isTauri) return demoWorkspaceFiles(dir)
  if (!cwd) return []
  return invoke<WorkspaceEntry[]>('workspace_files', { cwd, dir: dir || null })
}

export async function readWorkspaceFile(cwd: string, path: string): Promise<FilePreview> {
  if (!isTauri) return demoReadFile(path)
  return invoke<FilePreview>('workspace_read_file', { cwd, path })
}
