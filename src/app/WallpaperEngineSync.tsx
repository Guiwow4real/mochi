/**
 * The follower: while "sync every 5s" is on, re-read Wallpaper Engine's selection and point the
 * background at whatever it is showing.
 *
 * Two rules matter. It compares before writing, so a wallpaper that has not changed causes no
 * repaint and no disk churn. And a selection the window cannot draw is announced once per
 * wallpaper — remembered in storage, so relaunching the app does not repeat it — while the poll
 * keeps running: the user may switch WE to a video a minute later, and that should be picked up.
 */
import { useEffect } from 'preact/hooks'
import { readSetting } from './memory'
import { notify } from './notify'
import { writeBackground } from './background'
import { WE_SYNC_EVENT, WE_SYNC_INTERVAL, probeWallpaperEngine, readWeSync, readWeWarned, shouldWarn, warnedId, writeWeWarned } from './wallpaperEngine'

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export function WallpaperEngineSync() {
  useEffect(() => {
    if (!isTauri) return
    let timer: number | undefined
    let stopped = false
    // Remembered on disk, so a scene wallpaper does not re-announce itself on every launch.
    let warned = readWeWarned()

    const tick = async () => {
      const state = await probeWallpaperEngine()
      if (stopped || !state?.running) return
      if (state.path && state.kind) {
        if (readSetting('background') !== state.path) writeBackground(state.path)
        return
      }
      const id = warnedId(state)
      if (!shouldWarn(state, warned)) return
      warned = id
      writeWeWarned(id)
      notify(state.reason as string, 'warn')
    }

    const restart = () => {
      if (timer !== undefined) window.clearInterval(timer)
      timer = undefined
      if (!readWeSync()) return
      void tick()
      timer = window.setInterval(() => void tick(), WE_SYNC_INTERVAL)
    }

    restart()
    window.addEventListener(WE_SYNC_EVENT, restart)
    // A second window toggling the switch writes the same setting.
    window.addEventListener('storage', restart)
    return () => {
      stopped = true
      if (timer !== undefined) window.clearInterval(timer)
      window.removeEventListener(WE_SYNC_EVENT, restart)
      window.removeEventListener('storage', restart)
    }
  }, [])

  return null
}
