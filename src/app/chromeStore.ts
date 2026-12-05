/**
 * What a page tells the window about itself: breadcrumb labels and run state.
 *
 * The shell is mounted once for the life of the app, so navigation must not rebuild the sidebar
 * or the title bar. Pages publish their chrome here instead of wrapping themselves in `<Shell>`.
 */
import { useEffect, useState } from 'preact/hooks'
import type { RunState } from './Shell'

export type Chrome = {
  title: string
  project?: string
  subtitle?: string
  state?: RunState
  /** when the current run started, so the title bar can count */
  since?: number
  /** the stop was requested and the engine has not confirmed it yet */
  stopping?: boolean
  /** number of unanswered permission requests in the visible session */
  pending?: number
  /** the tool the CLI is currently running (mochi-bridge), shown in the running pill */
  tool?: string
  dirty?: boolean
}

let chrome: Chrome = { title: 'Workspace' }
const listeners = new Set<() => void>()

/**
 * Merge semantics: a page publishes what it knows and keeps the rest.
 * The old replace-everything API made every caller re-state fields owned by
 * another page (a probe that restored title alone silently dropped `project`
 * and a baseline assertion caught it). `title` stays required — a page that
 * cannot name itself has a real bug.
 */
export function setChrome(next: Partial<Chrome> & { title?: string }) {
  chrome = { ...chrome, ...next, title: next.title ?? chrome.title }
  for (const listener of listeners) listener()
}

/** For probes and teardown: put the store back to a known shape. */
export function resetChrome(next: Chrome) {
  chrome = { title: 'Workspace', ...next }
  for (const listener of listeners) listener()
}

export function useChrome(): Chrome {
  const [, bump] = useState(0)
  useEffect(() => {
    const listener = () => bump((n) => n + 1)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  return chrome
}