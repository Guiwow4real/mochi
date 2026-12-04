/**
 * A tiny ring buffer of what the app did and when, written to localStorage so it survives a
 * freeze and can be read from outside the webview.
 *
 * This exists because a stall that only reproduces on the user's machine cannot be diagnosed by
 * guessing: `mochi.diag` holds timestamps for clicks, renders and long tasks.
 */
const KEY = 'mochi.diag'
const LIMIT = 120

type Entry = { t: number; label: string; [key: string]: unknown }

export function mark(label: string, extra?: Record<string, unknown>) {
  try {
    const raw = localStorage.getItem(KEY)
    const log: Entry[] = raw ? (JSON.parse(raw) as Entry[]) : []
    log.push({ t: Math.round(performance.now()), label, ...extra })
    localStorage.setItem(KEY, JSON.stringify(log.slice(-LIMIT)))
  } catch {
    /* quota or private mode: diagnostics are never load-bearing */
  }
}

/** Long tasks are the first thing to check when the UI "freezes". */
export function watchLongTasks() {
  try {
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        mark('longtask', { ms: Math.round(entry.duration) })
      }
    })
    observer.observe({ entryTypes: ['longtask'] })
  } catch {
    /* unsupported */
  }
}

export function diagSnapshot(): Entry[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as Entry[]
  } catch {
    return []
  }
}