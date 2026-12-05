/**
 * Open-session tabs, browser style: sessions opened from the sidebar, the recent list or
 * "Continue" stay one click away instead of costing a scroll back through the tree.
 *
 * The hash still owns navigation; tabs are only a list of places. Closing the active tab
 * is the caller's job to redirect — the store never navigates by itself.
 */
import { useEffect, useState } from 'preact/hooks'

export type Tab = { path: string; label: string }

const KEY = 'mochi.tabs'
const MAX_TABS = 12

function read(): Tab[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed
      .flatMap((entry) =>
        entry && typeof entry === 'object' && typeof (entry as Tab).path === 'string'
          ? [{ path: (entry as Tab).path, label: String((entry as Tab).label ?? 'Session') }]
          : [],
      )
      .slice(0, MAX_TABS)
  } catch {
    return []
  }
}

let tabs: Tab[] = read()
const listeners = new Set<() => void>()

function emit() {
  try {
    localStorage.setItem(KEY, JSON.stringify(tabs))
  } catch {
    /* private mode: tabs still work for this run */
  }
  for (const listener of listeners) listener()
}

/** Adds the session if it is not opened yet; refreshing a stale label is free. */
export function openTab(path: string, label: string) {
  const existing = tabs.find((tab) => tab.path === path)
  if (existing) {
    if (existing.label !== label) {
      existing.label = label
      emit()
    }
    return
  }
  tabs = [...tabs, { path, label }].slice(-MAX_TABS)
  emit()
}

export function closeTab(path: string) {
  const next = tabs.filter((tab) => tab.path !== path)
  if (next.length === tabs.length) return
  tabs = next
  emit()
}

/** The tab to land on when `path` closes: its right neighbour, then its left one. */
export function neighbourOf(path: string): Tab | null {
  const at = tabs.findIndex((tab) => tab.path === path)
  if (at === -1) return null
  return tabs[at + 1] ?? tabs[at - 1] ?? null
}

export function useTabs(): Tab[] {
  const [, bump] = useState(0)
  useEffect(() => {
    const listener = () => bump((n) => n + 1)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  return tabs
}
