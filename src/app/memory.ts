/**
 * Per-session UI memory that must outlive a route change: the composer draft, the timeline
 * scroll position, and the last opened session. A desktop tool is expected to put you back
 * exactly where you left, so none of this lives in component state.
 */
type Memory = {
  draft: string
  scrollTop: number
  at: number
}

const bySession = new Map<string, Memory>()
const LAST_KEY = 'mochi.last-session'

function keyFor(target: { session?: string | null; project?: string | null }): string {
  if (target.session) return `s:${target.session}`
  if (target.project) return `p:${target.project}`
  return 'new'
}

export function readMemory(key: string): Memory {
  return bySession.get(key) ?? { draft: '', scrollTop: 0, at: 0 }
}

export function writeDraft(key: string, draft: string) {
  const previous = bySession.get(key) ?? { draft: '', scrollTop: 0, at: 0 }
  bySession.set(key, { ...previous, draft, at: Date.now() })
}

export function writeScroll(key: string, scrollTop: number) {
  const previous = bySession.get(key) ?? { draft: '', scrollTop: 0, at: 0 }
  bySession.set(key, { ...previous, scrollTop, at: Date.now() })
}

export function rememberLast(href: string, label: string) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ href, label, at: Date.now() }))
  } catch {
    /* private mode */
  }
}

export function lastSession(): { href: string; label: string; at: number } | null {  try {
    const raw = localStorage.getItem(LAST_KEY)
    if (!raw) return null
    if (raw.startsWith('{')) return JSON.parse(raw) as { href: string; label: string; at: number }
    return { href: raw, label: 'Previous session', at: 0 }
  } catch {
    return null
  }
}

/**
 * The start screen offers "Continue · <title>" from `mochi.last-session`. A deleted transcript
 * would leave that chip pointing at nothing, so the delete path calls this.
 */export function forgetLastSession(path: string) {
  try {
    const last = lastSession()
    if (!last) return
    if (last.href.includes(encodeURIComponent(path))) localStorage.removeItem(LAST_KEY)
  } catch {
    /* private mode */
  }
}

const SIDEBAR_KEY = 'sidebar'

/** The sidebar is open unless it was explicitly closed: a fresh install shows the session list. */
export function readSidebarOpen(): boolean {
  return readSetting(SIDEBAR_KEY) !== '0'
}

export function writeSidebarOpen(open: boolean) {
  writeSetting(SIDEBAR_KEY, open ? '1' : '0')
}

export function memoryKeyFor(target: { session?: string | null; project?: string | null }): string {
  return keyFor(target)
}
const COLLAPSED_KEY = 'mochi.collapsed-projects'

export function readCollapsed(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_KEY)
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

export function writeCollapsed(map: Record<string, boolean>) {
  try {
    localStorage.setItem(COLLAPSED_KEY, JSON.stringify(map))
  } catch {
    /* private mode */
  }
}

const SHOW_ALL_KEY = 'mochi.show-all-projects'

export function readShowAll(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(SHOW_ALL_KEY)
    return raw ? (JSON.parse(raw) as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

export function writeShowAll(map: Record<string, boolean>) {
  try {
    localStorage.setItem(SHOW_ALL_KEY, JSON.stringify(map))
  } catch {
    /* private mode */
  }
}

const PINNED_KEY = 'mochi.pinned-projects'

export function readPinned(): string[] {
  try {
    const raw = localStorage.getItem(PINNED_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

export function writePinned(list: string[]) {
  try {
    localStorage.setItem(PINNED_KEY, JSON.stringify(list))
  } catch {
    /* private mode */
  }
}

export function readSetting(key: string): string | null {
  try {
    return localStorage.getItem(`mochi.${key}`)
  } catch {
    return null
  }
}

export function writeSetting(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(`mochi.${key}`)
    else localStorage.setItem(`mochi.${key}`, value)
  } catch {
    /* private mode */
  }
}

const OPEN_TOOLS_KEY = 'mochi.open-tools'
const OPEN_TOOLS_LIMIT = 200

type OpenTools = Record<string, string[]>

function readOpenTools(): OpenTools {
  try {
    const raw = localStorage.getItem(OPEN_TOOLS_KEY)
    return raw ? (JSON.parse(raw) as OpenTools) : {}
  } catch {
    return {}
  }
}

export function readOpenToolKeys(sessionKey: string): string[] {
  return readOpenTools()[sessionKey] ?? []
}

export function writeOpenToolKeys(sessionKey: string, keys: string[]) {
  const all = readOpenTools()
  all[sessionKey] = keys.slice(-OPEN_TOOLS_LIMIT)
  try {
    localStorage.setItem(OPEN_TOOLS_KEY, JSON.stringify(all))
  } catch {
    /* private mode */
  }
}

const OPEN_RUNS_KEY = 'mochi.open-runs'
const OPEN_RUNS_LIMIT = 120

type OpenRuns = Record<string, string[]>

function readOpenRuns(): OpenRuns {
  try {
    const raw = localStorage.getItem(OPEN_RUNS_KEY)
    return raw ? (JSON.parse(raw) as OpenRuns) : {}
  } catch {
    return {}
  }
}

export function readOpenRunKeys(sessionKey: string): string[] {
  return readOpenRuns()[sessionKey] ?? []
}

export function writeOpenRunKeys(sessionKey: string, keys: string[]) {
  const all = readOpenRuns()
  all[sessionKey] = keys.slice(-OPEN_RUNS_LIMIT)
  try {
    localStorage.setItem(OPEN_RUNS_KEY, JSON.stringify(all))
  } catch {
    /* private mode */
  }
}

const SESSIONS_KEY = 'mochi.session-cache.v4'
const SESSIONS_MAX = 12
const EVENTS_MAX = 120
const TEXT_MAX = 2000

export type CachedEvent = {
  kind: string
  text: string
  /** tool call / result correlation and display metadata when the event is a tool */
  id?: string
  name?: string
  status?: string
}

type SessionCache = Record<string, { events: CachedEvent[]; at: number }>

function readSessionCache(): SessionCache {
  try {
    const raw = localStorage.getItem(SESSIONS_KEY)
    return raw ? (JSON.parse(raw) as SessionCache) : {}
  } catch {
    return {}
  }
}

export function readSessionEvents(path: string): CachedEvent[] | null {
  const entry = readSessionCache()[path]
  return entry?.events?.length ? entry.events : null
}

export function writeSessionEvents(path: string, events: CachedEvent[]) {
  const all = readSessionCache()
  all[path] = {
    events: events.slice(-EVENTS_MAX).map((event) => ({
      kind: event.kind,
      text: event.text.length > TEXT_MAX ? event.text.slice(0, TEXT_MAX) : event.text,
      id: event.id,
      name: event.name,
      status: event.status,
    })),
    at: Date.now(),
  }
  const trimmed = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, SESSIONS_MAX)
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify(Object.fromEntries(trimmed)))
  } catch {
    /* quota: the cache is an optimisation */
  }
}
