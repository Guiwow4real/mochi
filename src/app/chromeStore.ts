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
  dirty?: boolean
}

let chrome: Chrome = { title: 'Workspace' }
const listeners = new Set<() => void>()

export function setChrome(next: Chrome) {
  chrome = next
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