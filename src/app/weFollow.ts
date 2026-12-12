/**
 * The follower's decision, with no window and no storage: given what Wallpaper Engine is showing
 * and what the user was last warned about, should we speak?
 *
 * Kept apart from `wallpaperEngine.ts` so it can be unit-tested without Tauri or localStorage.
 */

export type WeProbe = {
  running: boolean
  path?: string | null
  title?: string | null
  kind?: string | null
  reason?: string | null
}

/** What a warning is *about*: the wallpaper, not the tick. */
export function warnedId(state: WeProbe): string {
  return state.title || state.kind || 'unsupported'
}

/**
 * Only an unsupported wallpaper deserves a notice, and only the first time that particular one
 * comes up — otherwise a scene would toast every five seconds, and once per launch.
 */
export function shouldWarn(state: WeProbe, warned: string | null): boolean {
  if (state.path && state.kind) return false
  if (!state.reason) return false
  return warned !== warnedId(state)
}
