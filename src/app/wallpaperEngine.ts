/**
 * Wallpaper Engine, as the window sees it: the probe, the "follow it" switch, and the poller.
 *
 * Wallpaper Engine already writes its selection to disk; the follower just re-reads it every few
 * seconds and points the background at the same file. Nothing is captured, re-encoded or kept in
 * memory, and a wallpaper the window cannot draw (a scene, a web wall) is reported exactly once —
 * otherwise a scene would toast every five seconds for as long as the app is open.
 */
import { invoke } from '@tauri-apps/api/core'
import { readSetting, writeSetting } from './memory'
import { warnedId, shouldWarn } from './weFollow'

export { warnedId, shouldWarn }

export type WeWallpaper = {
  running: boolean
  path?: string | null
  title?: string | null
  kind?: string | null
  reason?: string | null
}

export const WE_SYNC_KEY = 'weSync'
export const WE_SYNC_INTERVAL = 5_000
/** Fired on `window` when the switch flips, so the poller restarts immediately. */
export const WE_SYNC_EVENT = 'mochi:we-sync'
/** The last wallpaper we told the user we cannot mirror, so the warning survives a restart. */
export const WE_WARNED_KEY = 'weWarned'

export function readWeSync(): boolean {
  return readSetting(WE_SYNC_KEY) === '1'
}

export function writeWeSync(on: boolean) {
  writeSetting(WE_SYNC_KEY, on ? '1' : '0')
  window.dispatchEvent(new Event(WE_SYNC_EVENT))
}

/** What a warning is *about*: the wallpaper, not the tick. */

export function readWeWarned(): string | null {
  return readSetting(WE_WARNED_KEY)
}

export function writeWeWarned(id: string) {
  writeSetting(WE_WARNED_KEY, id)
}

/** Null when the probe itself failed (no Tauri, or a command error) — callers just skip the tick. */
export async function probeWallpaperEngine(): Promise<WeWallpaper | null> {
  try {
    return await invoke<WeWallpaper>('we_wallpaper')
  } catch {
    return null
  }
}
