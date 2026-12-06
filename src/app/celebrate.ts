/**
 * Task-complete moments are the rarest effect in the app, so they get the biggest budget.
 * They are also the easiest to overdo: bursts closer than MERGE_MS are merged into the
 * first one, and the layer removes itself after one second.
 */
const MERGE_MS = 1400
let lastAt = 0

export function celebrate() {
  const now = Date.now()
  if (now - lastAt < MERGE_MS) return
  lastAt = now
  window.dispatchEvent(new CustomEvent('mochi:celebrate'))
}
