/**
 * Anything that can take a beat says so, once, in the corner of the window.
 *
 * Reasons are counted, not boolean, so two overlapping loads don't cancel each other. The dot
 * waits 150 ms before appearing (a 4 ms scan must not flash) and stays at least 320 ms
 * (a spinner that vanishes instantly reads as a glitch).
 */
import { useEffect, useState } from 'preact/hooks'

/** Reason keys are short; the corner shows these instead. */
const LABELS: Record<string, string> = {
  index: 'Indexing sessions',
  session: 'Opening session',
  engine: 'Starting engine',
}

const tasks = new Map<string, number>()
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function beginBusy(reason: string) {
  tasks.set(reason, (tasks.get(reason) ?? 0) + 1)
  emit()
}

export function endBusy(reason: string) {
  const next = (tasks.get(reason) ?? 0) - 1
  if (next <= 0) tasks.delete(reason)
  else tasks.set(reason, next)
  emit()
}

/** Runs a promise while holding a busy reason. */
export async function withBusy<T>(reason: string, work: Promise<T>): Promise<T> {
  beginBusy(reason)
  try {
    return await work
  } finally {
    endBusy(reason)
  }
}

export function useBusyLabel(): string | null {
  const [label, setLabel] = useState<string | null>(null)
  useEffect(() => {
    let visibleSince = 0
    let hideTimer = 0
    let showTimer = 0

    const update = () => {
      const keys = [...tasks.keys()]
      if (keys.length === 0) {
        if (!visibleSince) return
        const visibleFor = Date.now() - visibleSince
        const wait = Math.max(0, 320 - visibleFor)
        clearTimeout(hideTimer)
        hideTimer = window.setTimeout(() => {
          visibleSince = 0
          setLabel(null)
        }, wait)
        return
      }
      clearTimeout(hideTimer)
      if (visibleSince) {
        setLabel(LABELS[keys[0]] ?? keys[0])
        return
      }
      clearTimeout(showTimer)
      showTimer = window.setTimeout(() => {
        visibleSince = Date.now()
        const first = [...tasks.keys()][0]
        setLabel(first ? LABELS[first] ?? first : null)
      }, 150)
    }

    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
      clearTimeout(hideTimer)
      clearTimeout(showTimer)
    }
  }, [])
  return label
}