/**
 * highlight.js, loaded once and only when something needs it.
 *
 * The grammars are a third of the app's JavaScript (155 KB of 460 KB), and no screen needs them
 * to paint: markdown highlights its code blocks in an effect after render, and the inspector
 * highlights a file the moment one is opened. Keeping them in the entry chunk made every start
 * parse them for nothing, so the module is imported dynamically and warmed on idle — by the time
 * a session or a file is open they are already in memory.
 *
 * Callers stay synchronous: `hljsNow()` returns null until the load lands, `useHljsVersion()`
 * re-renders whoever needs to try again.
 */
import { useEffect, useState } from 'preact/hooks'

export type Hljs = typeof import('highlight.js/lib/common')['default']

let loaded: Hljs | null = null
let pending: Promise<Hljs> | null = null
let version = 0
const listeners = new Set<() => void>()

/** The grammars, if they have arrived. */
export function hljsNow(): Hljs | null {
  return loaded
}

export function loadHljs(): Promise<Hljs> {
  if (loaded) return Promise.resolve(loaded)
  if (!pending) {
    pending = import('highlight.js/lib/common')
      .then((module) => {
        loaded = module.default ?? (module as unknown as Hljs)
        version += 1
        for (const listener of listeners) listener()
        return loaded
      })
      .catch((error) => {
        // a failed fetch must stay retryable, and must never break rendering
        pending = null
        throw error
      })
  }
  return pending
}

/** Bumped when the grammars land, so a memo that ran too early can run again. */
export function useHljsVersion(): number {
  const [seen, setSeen] = useState(version)
  useEffect(() => {
    const update = () => setSeen(version)
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])
  return seen
}

/** The grammars if they are here, and a re-render when they arrive. */
export function useHljs(): Hljs | null {
  useHljsVersion()
  return loaded
}

/**
 * Warms the module after the first paint. Idle is the point: this must never compete with the
 * boot render, and the payload is local so it lands in a few milliseconds once it starts.
 */
export function preloadHljs() {
  const start = () => void loadHljs().catch(() => {})
  const idle = (window as unknown as { requestIdleCallback?: (cb: () => void) => number })
    .requestIdleCallback
  if (idle) idle(start)
  else window.setTimeout(start, 250)
}
