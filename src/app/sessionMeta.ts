/**
 * Session index: the one read-only view of OMP's session store that both the sidebar and
 * the workspace start state need (Q §3). Scanning is a Tauri command, so every consumer
 * degrades to empty data in a plain browser instead of throwing.
 */
export type Row = {
  path: string
  dir: string
  sessionId: string
  title: string | null
  titleSource: string | null
  cwd: string | null
  startedAt: string | null
  /** Session file this one continues (OMP rolls resumed large sessions into a new file). */
  parentSession: string | null
  size: number
  modifiedMs: number
}

/**
 * True when `row` continues `other`'s file. OMP writes `parentSession` as either an
 * absolute path or a bare session id, so both shapes are recognised.
 */
export function continuesRow(row: Row, other: Row): boolean {
  const link = row.parentSession
  if (!link) return false
  return link === other.path || link.endsWith(other.path.replace(/\\/g, '/').split('/').pop() ?? '␀') || link === other.sessionId
}

/**
 * Follows parentSession links up to the conversation's oldest file. A link is an
 * absolute path or a bare session id; a missing target (the older file is not among
 * the rows) ends the walk where it is.
 */
export function chainRoot(row: Row, byPath: Map<string, Row>): string {
  let current = row
  for (let guard = 0; current.parentSession && guard < 32; guard++) {
    const link = current.parentSession
    const parent = byPath.get(link) ?? [...byPath.values()].find((candidate) => candidate.sessionId === link)
    if (!parent) break
    current = parent
  }
  return current.path
}

export type ScanReport = {
  root: string
  rows: Row[]
  filesSeen: number
  filesSkipped: number
  totalBytes: number
  elapsedMs: number
  errors: string[]
}

export type Project = {
  key: string
  name: string
  count: number
  rows: Row[]
}

export function relativeTime(ms: number): string {
  const delta = Date.now() - ms
  const minutes = Math.round(delta / 60000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.round(hours / 24)
  if (days < 30) return `${days}d`
  return `${Math.round(days / 30)}mo`
}

/** Prose form for a sentence ("2h ago"), where a bare "now" reads wrong. */
export function agoText(ms: number): string {
  const value = relativeTime(ms)
  return value === 'now' ? 'just now' : `${value} ago`
}

/** Last path segment of a cwd, for a readable group label. */
export function projectName(row: Row): string {
  const source = row.cwd ?? row.dir
  const parts = source.split(/[\\/]/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1] : row.dir
}

/** Leading pictographs are decoration in a title; the list is UI and stays emoji-free. */
const LEADING_EMOJI = /^[\p{Extended_Pictographic}\p{Emoji_Component}\uFE0F\u200D\s]+/u

export function sessionLabel(row: Row): string {
  const title = row.title?.trim().replace(LEADING_EMOJI, '')
  if (title) return title
  return 'Untitled'
}

/** Groups the newest-first scan into project buckets, each with its own sessions. */
export function groupProjects(rows: Row[]): Project[] {
  const buckets = new Map<string, Project>()
  for (const row of rows) {
    const key = row.cwd ?? row.dir
    const bucket = buckets.get(key) ?? { key, name: projectName(row), count: 0, rows: [] }
    bucket.count += 1
    bucket.rows.push(row)
    buckets.set(key, bucket)
  }
  return [...buckets.values()]
}

/** Day buckets for a project's session list: Today / Yesterday / "Nov 24". */
export function dayGroups(rows: Row[]): Array<{ label: string; rows: Row[] }> {
  const startOfToday = new Date()
  startOfToday.setHours(0, 0, 0, 0)
  const today = startOfToday.getTime()
  const day = 86_400_000
  const out: Array<{ label: string; rows: Row[] }> = []

  for (const row of rows) {
    const stamp = row.modifiedMs
    const offset = Math.floor((today - new Date(stamp).setHours(0, 0, 0, 0)) / day)
    const label =
      offset <= 0
        ? 'Today'
        : offset === 1
          ? 'Yesterday'
          : new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
    const last = out[out.length - 1]
    if (last && last.label === label) last.rows.push(row)
    else out.push({ label, rows: [row] })
  }
  return out
}
