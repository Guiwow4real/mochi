/**
 * Session-level run state for the sidebar lights. The engine is a singleton, so at most one
 * session is live; completed/failed states fade out on their own and are kept briefly so a
 * click through the list still shows what just happened.
 */
import { useEffect, useState } from 'preact/hooks'

export type SessionState = 'running' | 'approval' | 'done' | 'error'
type Entry = { state: SessionState; at: number }

const states = new Map<string, Entry>()
const timers = new Map<string, number>()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function setSessionState(path: string | null | undefined, state: SessionState | null) {
  if (!path) return
  const previous = states.get(path)
  if (state === null) {
    if (!previous) return
    states.delete(path)
    emit()
    return
  }
  if (previous?.state === state) return
  states.set(path, { state, at: Date.now() })
  const oldTimer = timers.get(path)
  if (oldTimer) window.clearTimeout(oldTimer)
  if (state === 'done' || state === 'error') {
    const life = state === 'done' ? 6000 : 30_000
    timers.set(
      path,
      window.setTimeout(() => {
        if (states.get(path)?.state === state) {
          states.delete(path)
          emit()
        }
      }, life),
    )
  }
  emit()
}

export function useSessionStates(): Record<string, SessionState> {
  const [snapshot, setSnapshot] = useState<Record<string, SessionState>>(() => {
    const initial: Record<string, SessionState> = {}
    for (const [path, entry] of states) initial[path] = entry.state
    return initial
  })
  useEffect(() => {
    const update = () => {
      const next: Record<string, SessionState> = {}
      for (const [path, entry] of states) next[path] = entry.state
      setSnapshot(next)
    }
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])
  return snapshot
}

/** Browser fixture only: give the demo sidebar a few real-looking states. */
export function seedDemoStates(paths: string[]) {
  const order: SessionState[] = ['running', 'approval', 'done', 'error']
  order.forEach((state, index) => {
    const path = paths[index]
    if (path) setSessionState(path, state)
  })
}
