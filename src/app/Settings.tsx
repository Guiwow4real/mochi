/**
 * Settings (Q §3): the things a desktop tool owes you a place to change.
 *
 * Everything here writes through `memory.ts` so the choice survives a restart, and applies
 * immediately — no Save button, no reload.
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { Icon } from './icons'
import { setChrome } from './chromeStore'
import { ACCENT_IDS, applyTokens, buildPalette, getAccent, setAccent } from '../design/palette'
import { readSetting, writeSetting } from './memory'
import {
  BACKGROUND_EXTENSIONS,
  backgroundKind,
  readBackground,
  readBackgroundDim,
  writeBackground,
  writeBackgroundDim,
  type BackgroundSpec,
} from './background'
import { ensureIndex, useSessionStore, invalidate } from './sessionStore'
import { useFx } from './fx'
import { readWeSync, writeWeSync } from './wallpaperEngine'

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Mirrors `we::WeWallpaper` in src-tauri/src/we.rs. */
type WeWallpaper = {
  running: boolean
  path?: string | null
  title?: string | null
  kind?: string | null
  reason?: string | null
}

type ThemeMode = 'system' | 'light' | 'dark'

const ACCENT_LABEL: Record<string, string> = {
  lavender: 'Lavender',
  sage: 'Sage',
  amber: 'Amber',
  clay: 'Clay',
}

const ACCENT_SWATCH: Record<string, string> = {
  lavender: '#a89ec9',
  sage: '#8ea887',
  amber: '#c39c66',
  clay: '#bd8a75',
}

function resolveScheme(mode: ThemeMode): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function humanSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

export function Settings() {
  const [theme, setTheme] = useState<ThemeMode>((readSetting('theme') as ThemeMode) ?? 'system')
  const [accent, setAccentState] = useState<string>(getAccent())
  const [bg, setBg] = useState<BackgroundSpec | null>(() => readBackground())
  const [dim, setDim] = useState<number>(() => Math.round(readBackgroundDim() * 100))
  // Wallpaper Engine is only asked once per visit: the answer is a process scan plus a file read.
  const [we, setWe] = useState<WeWallpaper | null>(null)
  const [weNote, setWeNote] = useState<string | null>(null)
  const [weSync, setWeSyncState] = useState<boolean>(() => readWeSync())
  const fx = useFx()
  const [approval, setApproval] = useState(readSetting('approval') ?? 'always-ask')
  const [paths, setPaths] = useState<{ sessionsRoot?: string; configRoot?: string; sessionsRootExists?: boolean }>({})
  const { rows, projects, elapsedMs, loading } = useSessionStore()

  useEffect(() => {
    if (!isTauri) return
    invoke<{ sessionsRoot: string; configRoot: string; sessionsRootExists: boolean }>('omp_paths')
      .then(setPaths)
      .catch(() => {})
  }, [])

  // Wallpaper Engine: one probe on arrival. If it is running the row appears; the button mirrors
  // whatever it is currently showing, which is a file on disk, so no capture and no re-encode.
  useEffect(() => {
    if (!isTauri) return
    let live = true
    invoke<WeWallpaper>('we_wallpaper')
      .then((state) => {
        if (live) setWe(state)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [])

  // follow the OS while the mode is "system"
  useEffect(() => {
    if (theme !== 'system') return
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.scheme = query.matches ? 'dark' : 'light'
    }
    apply()
    query.addEventListener('change', apply)
    return () => query.removeEventListener('change', apply)
  }, [theme])

  const chooseTheme = (mode: ThemeMode) => {
    setTheme(mode)
    writeSetting('theme', mode)
    document.documentElement.dataset.scheme = resolveScheme(mode)
  }

  const chooseAccent = (id: string) => {
    setAccentState(id)
    writeSetting('accent', id)
    setAccent(id)
    applyTokens(buildPalette())
  }

  const chooseBackground = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        title: 'Choose a background image or video',
        filters: [{ name: 'Image or video', extensions: BACKGROUND_EXTENSIONS }],
      })
      if (typeof picked !== 'string' || !picked || !backgroundKind(picked)) return
      writeBackground(picked)
      setBg(readBackground())
    } catch {
      /* the picker is a Tauri capability; a browser build simply has none */
    }
  }

  const clearBackground = () => {
    writeBackground(null)
    setBg(null)
    setWeNote(null)
  }

  const syncFromWallpaperEngine = () => {
    if (!we?.path || !we.kind) return
    writeBackground(we.path)
    setBg(readBackground())
    const name = we.title || we.path.split(/[\\/]/).pop() || 'wallpaper'
    setWeNote(`Mirrored “${name}”.`)
  }

  const chooseDim = (value: number) => {
    setDim(value)
    writeBackgroundDim(value / 100)
    setBg(readBackground())
  }

  // YOLO is a two-click switch: arm, then confirm within 4s — no accidental full-auto
  const [armed, setArmed] = useState(false)
  const [count, setCount] = useState(4)
  const armTimer = useRef<number | null>(null)
  const disarm = () => {
    if (armTimer.current !== null) window.clearInterval(armTimer.current)
    armTimer.current = null
    setArmed(false)
    setCount(4)
  }
  // leaving the page with the switch armed would leak a one-shot timer
  useEffect(() => () => {
    if (armTimer.current !== null) window.clearInterval(armTimer.current)
  }, [])

  const chooseApproval = (mode: string) => {
    setApproval(mode)
    writeSetting('approval', mode)
  }

  const totalBytes = rows.reduce((sum, row) => sum + row.size, 0)

  useEffect(() => {
    setChrome({ title: 'Settings', subtitle: paths.configRoot })
  }, [paths.configRoot])

  return (
    <>
      <div class="settings">
        <section class="set-section">
          <h2 class="set-h">Appearance</h2>

          <div class="set-row">
            <div class="set-label">
              Theme
              <span class="set-note">Follows the OS until you pick one.</span>
            </div>
            <div class="seg" role="group" aria-label="Theme">
              {(['system', 'light', 'dark'] as ThemeMode[]).map((mode) => (
                <button
                  key={mode}
                  class={theme === mode ? 'on' : ''}
                  aria-pressed={theme === mode}
                  onClick={() => chooseTheme(mode)}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              Accent
              <span class="set-note">State, focus and the primary action only.</span>
            </div>
            <div class="set-accents" role="group" aria-label="Accent">
              {ACCENT_IDS.map((id) => (
                <button
                  key={id}
                  class={`set-accent${accent === id ? ' on' : ''}`}
                  aria-pressed={accent === id}
                  onClick={() => chooseAccent(id)}
                  title={ACCENT_LABEL[id]}
                >
                  <span class="set-dot" style={`background:${ACCENT_SWATCH[id]}`} />
                  {ACCENT_LABEL[id]}
                </button>
              ))}
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              Motion
              <span class="set-note">
                One switch for every effect. Calm keeps the room quiet; Full is for showing off.
                {fx.effective === 'off' && fx.pref !== 'off' ? ' The OS reduced-motion setting is forcing Off.' : ''}
              </span>
            </div>
            <div class="seg" role="group" aria-label="Motion">
              {(['off', 'calm', 'full'] as const).map((level) => (
                <button
                  key={level}
                  class={fx.pref === level ? 'on' : ''}
                  aria-pressed={fx.pref === level}
                  onClick={() => fx.set(level)}
                >
                  {level}
                </button>
              ))}
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              Background
              <span class="set-note">
                An image or a short video behind the window — Wallpaper Engine exports work.
                The file is streamed from disk rather than loaded into memory, and a video
                pauses whenever Mochi is hidden or unfocused; Motion = Off leaves one still frame.
              </span>
            </div>
            <div class="set-bg">
              <span class={`set-bg-name t-mono${bg ? '' : ' empty'}`} title={bg?.path ?? ''}>
                {bg ? bg.path.split(/[\\/]/).pop() || bg.path : 'None'}
              </span>
              <button class="qbtn" onClick={() => void chooseBackground()}>
                <Icon name="folder" size={12} />
                {bg ? 'Change…' : 'Choose…'}
              </button>
              {bg && (
                <button class="qbtn" onClick={clearBackground}>
                  Clear
                </button>
              )}
            </div>
          </div>

          {bg && (
            <div class="set-row">
              <div class="set-label">
                Dim
                <span class="set-note">
                  How much of the wallpaper shows through. Lower is calmer and keeps text legible.
                </span>
              </div>
              <div class="set-bg">
                <input
                  class="set-range"
                  type="range"
                  min="0"
                  max="90"
                  step="5"
                  value={dim}
                  aria-label="Background dimness"
                  onInput={(event) => chooseDim(Number((event.currentTarget as HTMLInputElement).value))}
                />
                <span class="set-value t-mono">{dim}%</span>
              </div>
            </div>
          )}

          {we?.running && (
            <div class="set-row">
              <div class="set-label">
                Wallpaper Engine
                <span class="set-note">
                  {weNote ??
                    we.reason ??
                    (we.title
                      ? `Showing “${we.title}”. Mirrors that file directly — nothing is captured or re-encoded.`
                      : 'Running, but no wallpaper is selected.')}
                </span>
              </div>
              <div class="set-bg">
                <label class="set-check" title="Re-check Wallpaper Engine every 5 seconds and follow its wallpaper">
                  <input
                    type="checkbox"
                    checked={weSync}
                    onChange={(event) => {
                      const on = (event.currentTarget as HTMLInputElement).checked
                      setWeSyncState(on)
                      writeWeSync(on)
                    }}
                  />
                  Realtime Sync
                </label>
                <button
                  class="qbtn"
                  disabled={!we.path}
                  title={we.path ?? 'Wallpaper Engine is showing a scene or web wallpaper'}
                  onClick={syncFromWallpaperEngine}
                >
                  <Icon name="sync" size={12} />
                  Sync now
                </button>
              </div>
            </div>
          )}
        </section>

        <section class="set-section">
          <h2 class="set-h">Engine</h2>

          <div class="set-row">
            <div class="set-label">
              Approval
              <span class="set-note">
                Default for new sessions; the composer can override it per session. With ask
                first, every command and file write waits for your click; YOLO runs everything
                unprompted.
              </span>
            </div>
            <div class="seg" role="group" aria-label="Approval">
              <button
                class={approval === 'always-ask' ? 'on' : ''}
                aria-pressed={approval === 'always-ask'}
                onClick={() => chooseApproval('always-ask')}
              >
                ask first
              </button>
              <button
                class={`yolo${armed ? ' armed' : ''}${approval === 'yolo' ? ' on' : ''}`}
                aria-pressed={approval === 'yolo'}
                title={approval === 'yolo' ? 'Every action runs without asking' : 'Click once to arm, again to confirm'}
                onClick={() => {
                  if (approval === 'yolo') return chooseApproval('always-ask')
                  if (armed) {
                    disarm()
                    chooseApproval('yolo')
                  } else {
                    setArmed(true)
                    setCount(4)
                    window.clearInterval(armTimer.current)
                    armTimer.current = window.setInterval(() => {
                      setCount((n) => {
                        if (n <= 1) {
                          window.clearInterval(armTimer.current)
                          setArmed(false)
                          return 4
                        }
                        return n - 1
                      })
                    }, 1000)
                  }
                }}
              >
                {armed ? `sure? ${count}` : 'YOLO'}
              </button>
            </div>
          </div>

          <div class="set-row">
            <div class="set-label">
              Sessions store
              <span class="set-note t-mono">{paths.sessionsRoot ?? '—'}</span>
            </div>
            <div class="set-value">{paths.sessionsRootExists === false ? 'missing' : 'ok'}</div>
          </div>

          <div class="set-row">
            <div class="set-label">
              OMP config
              <span class="set-note t-mono">{paths.configRoot ?? '—'}</span>
            </div>
            <div class="set-value">read-only</div>
          </div>

          <div class="set-row">
            <div class="set-label">
              Index
              <span class="set-note">
                {rows.length} sessions · {projects.length} projects · {humanSize(totalBytes)}
                {elapsedMs !== null && ` · scanned in ${elapsedMs} ms`}
              </span>
            </div>
            <button
              class="qbtn"
              disabled={loading}
              onClick={() => {
                invalidate()
                void ensureIndex(true)
              }}
            >
              <Icon name="zap" size={12} />
              {loading ? 'Scanning…' : 'Rescan'}
            </button>
          </div>
        </section>

        <section class="set-section">
          <h2 class="set-h">About</h2>
          <div class="set-row">
            <div class="set-label">Mochi</div>
            <div class="set-value t-mono">v{__APP_VERSION__} · MIT · Tauri 2 + Preact 11</div>
          </div>
          <div class="set-row">
            <div class="set-label">Type</div>
            <div class="set-value">IBM Plex Sans · JetBrains Mono</div>
          </div>
          <div class="set-row">
            <div class="set-label">Engine</div>
            <div class="set-value t-mono">omp acp · JSON-RPC 2.0 over stdio</div>
          </div>
          <div class="set-row">
            <div class="set-label">Source</div>
            <a class="qbtn" href="https://github.com/Guiwow4real/mochi" target="_blank" rel="noreferrer">
              Repository
            </a>
          </div>
        </section>
      </div>
    </>
  )
}