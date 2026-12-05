/**
 * One session index for the whole window (Q §3 interaction note).
 *
 * Every route used to call `sessions_scan` on mount, so switching pages re-read 288 files and
 * the sidebar visibly rebuilt itself. This module owns the scan: it runs once, keeps the rows in
 * memory, and revalidates on the watcher's `index://changed` or after the TTL. Components read
 * the same snapshot, so navigation is a re-render, not a reload.
 */
import { useEffect, useState } from 'preact/hooks'
import { invoke } from '@tauri-apps/api/core'
import { beginBusy, endBusy } from './busy'
import { listen } from '@tauri-apps/api/event'
import { groupProjects, type Project, type Row, type ScanReport } from './sessionMeta'

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
const TTL_MS = 30_000

export type Snapshot = {
  rows: Row[]
  projects: Project[]
  recent: Row[]
  elapsedMs: number | null
  loading: boolean
  loadedAt: number
}

const CACHE_KEY = 'mochi.index-cache'

/** Last scan, hydrated synchronously: a cold start should not show an empty sidebar. */
function hydrate(): Snapshot | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY)
    if (!raw) return null
    const cached = JSON.parse(raw) as { rows: Row[]; elapsedMs: number | null; at: number }
    if (!Array.isArray(cached.rows) || cached.rows.length === 0) return null
    return {
      rows: cached.rows,
      projects: groupProjects(cached.rows),
      recent: cached.rows.slice(0, 3),
      elapsedMs: cached.elapsedMs,
      loading: false,
      loadedAt: 0,
    }
  } catch {
    return null
  }
}

let snapshot: Snapshot = hydrate() ?? {
  rows: [],
  projects: [],
  recent: [],
  elapsedMs: null,
  loading: false,
  loadedAt: 0,
}
const listeners = new Set<() => void>()
let inflight: Promise<void> | null = null

function emit() {
  for (const listener of listeners) listener()
}

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getSnapshot(): Snapshot {
  return snapshot
}

/** Rows from the current snapshot, for callers that must read synchronously after a refresh. */
export function getSnapshotRows(): Row[] {
  return snapshot.rows
}

/**
 * Browser-only demo rows, so the shell can be developed and clicked through without the host.
 * The desktop build never takes this branch: `isTauri` is always true there.
 */
function demoSnapshot(): Snapshot {
  const now = Date.now()
  const projects = [
    { key: '/demo/mochi', name: 'mochi', count: 14 },
    { key: '/demo/mochi-plan', name: 'mochi-plan', count: 9 },
    { key: '/demo/api-server', name: 'api-server', count: 4 },
    { key: '/demo/notes', name: 'notes', count: 2 },
    { key: '/demo/tmp', name: 'tmp', count: 3 },
    { key: '/demo/downloads', name: 'downloads', count: 1 },
  ]
  const titles = [
    'Resume a session in place',
    'Markdown rendering for agent output',
    'Windowing the event timeline',
    'Read-only preview for large sessions',
    'Live sync with the CLI',
    'Design tokens: first pass',
    'Sidebar: pin a project',
    'Settings page',
    'Tool row durations',
    'Session search',
  ]
  const rows = projects.flatMap((project, projectIndex) =>
    Array.from({ length: Math.min(project.count, projectIndex === 0 ? 6 : 3) }, (_, index) => ({
      path: `${project.key}\\session-${projectIndex}-${index}.jsonl`,
      dir: project.name,
      sessionId: `demo-${projectIndex}-${index}`,
      title: titles[(projectIndex * 3 + index) % titles.length],
      titleSource: 'demo',
      cwd: project.key,
      startedAt: null,
      parentSession: null,
      size: 4096 + index * 512,
      modifiedMs: now - index * 3_600_000 - projectIndex * 86_400_000,
    })),
  )
  return { rows, projects: groupProjects(rows), recent: rows.slice(0, 3), elapsedMs: 4, loading: false, loadedAt: Date.now() }
}

/** Refreshes the index when it is stale. Concurrent callers share one scan. */
export function ensureIndex(force = false): Promise<void> {
  if (!isTauri) {
    if (snapshot.rows.length === 0) {
      snapshot = demoSnapshot()
      emit()
    }
    return Promise.resolve()
  }
  if (!force && snapshot.loadedAt > 0 && Date.now() - snapshot.loadedAt < TTL_MS) {
    return Promise.resolve()
  }
  if (inflight) return inflight
  snapshot = { ...snapshot, loading: true }
  emit()
  beginBusy('index')
  inflight = invoke<ScanReport>('sessions_scan')
    .then((report) => {
      snapshot = {
        rows: report.rows,
        projects: groupProjects(report.rows),
        recent: report.rows.slice(0, 3),
        elapsedMs: report.elapsedMs,
        loading: false,
        loadedAt: Date.now(),
      }
      try {
        localStorage.setItem(
          CACHE_KEY,
          JSON.stringify({ rows: report.rows.slice(0, 400), elapsedMs: report.elapsedMs, at: Date.now() }),
        )
      } catch {
        /* quota: the cache is an optimisation, not a requirement */
      }
      emit()
    })
    .catch(() => {
      snapshot = { ...snapshot, loading: false, loadedAt: Date.now() }
      emit()
    })
    .finally(() => {
      endBusy('index')
      inflight = null
    })
  return inflight
}

/** Marks the index stale without dropping it: the next read refreshes in the background. */
export function invalidate() {
  snapshot = { ...snapshot, loadedAt: 0 }
}

let watching = false
function watchOnce() {
  if (watching || !isTauri) return
  watching = true
  let timer: ReturnType<typeof setTimeout> | undefined
  listen<{ count: number }>('index://changed', () => {
    // an agent turn writes many files; one rescan per burst is enough
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      invalidate()
      void ensureIndex()
    }, 600)
  }).catch(() => {
    watching = false
  })
  void invoke('watch_start').catch(() => {})
}

export function useSessionStore(): Snapshot {
  const [, bump] = useState(0)
  useEffect(() => {
    watchOnce()
    const unsubscribe = subscribe(() => bump((n) => n + 1))
    void ensureIndex()
    return unsubscribe
  }, [])
  return snapshot
}