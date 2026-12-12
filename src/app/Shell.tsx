import type { ComponentChildren } from 'preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Icon, IconSprite } from './icons'
import { CommandPalette } from './controls'
import { TitleBar } from './TitleBar'
import { chainRoot, dayGroups, relativeTime, sessionLabel } from './sessionMeta'
import { ensureIndex, invalidate, useSessionStore } from './sessionStore'
import { readCollapsed, readPinned, readShowAll, writeCollapsed, writePinned, writeShowAll, forgetLastSession, readSidebarOpen, writeSidebarOpen } from './memory'
import { closeTab, neighbourOf, openTab, useTabs } from './tabs'
import { useChrome } from './chromeStore'
import { useInspector } from './inspectorStore'
import { useBusyLabel } from './busy'
import { mark } from './diag'
import { seedDemoStates, useSessionStates } from './runStore'
import { SessionDot } from './SessionDot'
import { CelebrationLayer } from './CelebrationLayer'
import { BackgroundCanvas } from './BackgroundCanvas'
import { BackgroundMedia } from './BackgroundMedia'
import { WallpaperEngineSync } from './WallpaperEngineSync'
import { ToastHost } from './ToastHost'
import { readExtensions, type ExtensionSkill } from './extensionApi'
import { invoke } from '@tauri-apps/api/core'
import { notify } from './notify'

export type RunState = 'idle' | 'running' | 'approval' | 'done' | 'error'

/** First match of the query in a label, so a search shows why a row is in the list. */
function highlight(text: string, needle: string) {
  if (!needle) return text
  const index = text.toLowerCase().indexOf(needle.toLowerCase())
  if (index < 0) return text
  return (
    <>
      {text.slice(0, index)}
      <mark class="hit">{text.slice(index, index + needle.length)}</mark>
      {text.slice(index + needle.length)}
    </>
  )
}

/** A muted, stable hue per project name: colour as identity, never as decoration. */
function projectHue(name: string): number {
  let hash = 0
  for (let i = 0; i < name.length; i += 1) hash = (hash * 31 + name.charCodeAt(i)) % 360
  return hash
}

/** Module scope on purpose: the sidebar's entrance is a first-impression, not a route transition. */
let hasEnteredOnce = false

/**
 * Application shell (Q §3): sidebar + title bar + canvas.
 *
 * The sidebar is navigation, not content. It lists projects and their newest sessions, with one
 * search field at the top: a session is one click away, and a click resumes that conversation
 * instead of opening a second list of the same thing.
 */
type MenuItem = {
  label: string
  icon: string
  run: () => void
  /** Paints the row as destructive. */
  danger?: boolean
  /** Leave the menu open, because the click only opens a question. */
  keepOpen?: boolean
}
type MenuState = { x: number; y: number; title: string; items: MenuItem[] } | null

/** New session = the launch screen, even when the app is already showing it. */
function newSession() {
  location.hash = '#/'
  window.dispatchEvent(new Event('mochi:new-session'))
}

export function Shell(props: { children: ComponentChildren }) {
  const chrome = useChrome()
  const inspector = useInspector()
  const busy = useBusyLabel()
  const working = chrome.state === 'running' || chrome.state === 'approval'
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(-1)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readCollapsed())
  const [pinned, setPinned] = useState<string[]>(() => readPinned())
  const [showAll, setShowAll] = useState<Record<string, boolean>>(() => readShowAll())
  const [menu, setMenu] = useState<MenuState>(null)
  const [sidebar, setSidebar] = useState<boolean>(() => readSidebarOpen())
  // motion is armed by the first manual toggle, so restoring a collapsed sidebar at launch
  // does not play an entrance the user did not ask for
  const [sidebarTouched, setSidebarTouched] = useState(false)
  // timestamps are pure derivations; a heartbeat re-derives them as minutes pass
  const [, setClockTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((tick) => tick + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [paletteSkills, setPaletteSkills] = useState<ExtensionSkill[]>([])
  const [paletteFocus, setPaletteFocus] = useState<string | undefined>(undefined)
  const slashOrigin = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null)
  const [entering, setEntering] = useState(() => !hasEnteredOnce)
  useEffect(() => {
    hasEnteredOnce = true
  }, [])
  const navRef = useRef<HTMLElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  const { projects, rows, loading, elapsedMs } = useSessionStore()
  const runStates = useSessionStates()

  // The browser demo has no engine, but the sidebar lights should still be inspectable.
  useEffect(() => {
    if ('__TAURI_INTERNALS__' in window || rows.length < 5) return
    seedDemoStates(rows.slice(0, 4).map((row) => row.path))
  }, [rows.length])

  const hash = typeof location !== 'undefined' ? location.hash || '#/' : '#/'
  const params = new URLSearchParams(hash.split('?')[1] ?? '')
  const activeProject = params.get('project')
  const activeSession = params.get('session')
  const activeRow = useMemo(
    () => (activeSession ? rows.find((row) => row.path === activeSession) : undefined),
    [activeSession, rows],
  )
  // a session route has no `project` param; derive it so the folder stays highlighted
  const activeProjectKey = activeProject ?? (activeRow ? (activeRow.cwd ?? activeRow.dir) : null)
  const openTabs = useTabs()
  // Skills are read from the same folders the engine sees; the palette is only a view.
  const paletteCwd = activeRow?.cwd ?? activeRow?.dir ?? rows[0]?.cwd ?? rows[0]?.dir ?? ''
  useEffect(() => {
    if (!paletteOpen) return
    let alive = true
    void readExtensions(paletteCwd)
      .then((report) => {
        if (alive) setPaletteSkills(report.skills.filter((skill) => skill.enabled))
      })
      .catch(() => {
        if (alive) setPaletteSkills([])
      })
    return () => {
      alive = false
    }
  }, [paletteOpen, paletteCwd])

  // `/` is the command surface: it works from any text field, not from a dedicated button.
  useEffect(() => {
    const onSlash = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
      if (event.defaultPrevented) return
      const target = event.target as HTMLElement | null
      if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return
      if (target.disabled || target.readOnly) return
      if (
        target instanceof HTMLInputElement &&
        ['button', 'checkbox', 'color', 'file', 'radio', 'range', 'submit'].includes(target.type)
      ) return
      if (target.closest('dialog.palette')) return
      event.preventDefault()
      slashOrigin.current = target
      setPaletteFocus('Skill')
      setPaletteOpen(true)
    }
    window.addEventListener('keydown', onSlash, true)
    return () => window.removeEventListener('keydown', onSlash, true)
  }, [])

  const insertSlash = (text: string, origin = slashOrigin.current) => {
    slashOrigin.current = null
    const composer = document.querySelector<HTMLTextAreaElement>('[data-mochi-composer]')
    if (origin?.isConnected && origin !== composer) {
      const start = origin.selectionStart ?? origin.value.length
      const end = origin.selectionEnd ?? start
      origin.setRangeText(text, start, end, 'end')
      origin.dispatchEvent(new Event('input', { bubbles: true }))
      origin.focus()
      return
    }
    const target = composer ?? origin
    if (target?.isConnected) {
      target.dispatchEvent(new CustomEvent('mochi:insert', { detail: { text }, bubbles: true }))
      return
    }
    if (!location.hash.startsWith('#/')) location.hash = '#/'
    window.setTimeout(() => {
      document
        .querySelector<HTMLTextAreaElement>('[data-mochi-composer]')
        ?.dispatchEvent(new CustomEvent('mochi:insert', { detail: { text }, bubbles: true }))
    }, 240)
  }

  // a session opened by any route (sidebar, recent, Continue, palette) earns a tab
  useEffect(() => {
    if (!activeSession) return
    const row = rows.find((candidate) => candidate.path === activeSession)
    openTab(activeSession, row ? sessionLabel(row) : 'Session')
  }, [activeSession, rows])

  const needle = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!needle) return projects
    return projects
      .map((project) => ({
        ...project,
        rows: project.rows.filter(
          (row) =>
            sessionLabel(row).toLowerCase().includes(needle) ||
            (row.cwd ?? row.dir).toLowerCase().includes(needle),
        ),
      }))
      .filter((project) => project.rows.length > 0 || project.name.toLowerCase().includes(needle))
  }, [projects, needle])

  // pinned projects first, in the order they were pinned; the rest keep recency order
  const ordered = useMemo(() => {
    const pinnedSet = new Set(pinned)
    const head = pinned
      .map((key) => visible.find((project) => project.key === key))
      .filter((project): project is (typeof visible)[number] => !!project)
    return [...head, ...visible.filter((project) => !pinnedSet.has(project.key))]
  }, [visible, pinned])

  /**
   * One conversation can appear as several rows: OMP keeps a resumed large session's title
   * but appends into a fresh file linked through `parentSession` (the ×N copies). Rows are
   * collapsed by the strongest available identity — chain link first (newest wins), title
   * only as the fallback — so unrelated sessions that merely share a title stay separate.
   */
  const dedupe = useCallback((rows: typeof ordered[number]['rows']) => {
    const groups = new Map<string, { row: (typeof rows)[number]; copies: number }>()
    const order: string[] = []
    const byPath = new Map(rows.map((row) => [row.path, row] as const))
    for (const row of rows) {
      const label = sessionLabel(row)
      const key = label === 'Untitled' ? `untitled:${row.path}` : `chain:${chainRoot(row, byPath)}`
      const existing = groups.get(key)
      if (existing) {
        existing.copies += 1
        continue
      }
      order.push(key)
      groups.set(key, { row, copies: 1 })
    }
    return order.map((key) => groups.get(key)!)
  }, [])

  const flat = useMemo(
    () =>
      ordered.flatMap((project) =>
        collapsed[project.key] ? [] : dedupe(project.rows).map((group) => group.row),
      ),
    [ordered, collapsed, dedupe],
  )

  const togglePin = (key: string) => {
    setPinned((previous) => {
      const next = previous.includes(key) ? previous.filter((entry) => entry !== key) : [...previous, key]
      writePinned(next)
      return next
    })
  }

  const toggleProject = (key: string) => {
    setCollapsed((previous) => {
      const next = { ...previous, [key]: !previous[key] }
      writeCollapsed(next)
      return next
    })
  }

  // a collapsed folder that contains the session you just opened must not hide it
  useEffect(() => {
    if (!activeProjectKey) return
    setCollapsed((previous) => {
      if (!previous[activeProjectKey]) return previous
      const next = { ...previous, [activeProjectKey]: false }
      writeCollapsed(next)
      return next
    })
  }, [activeProjectKey])

  useEffect(() => {
    navRef.current?.querySelector('.srow.active')?.scrollIntoView({ block: 'nearest' })
  }, [activeSession, activeProjectKey])


  useEffect(() => {
    const timer = window.setTimeout(() => setEntering(false), 900)
    return () => window.clearTimeout(timer)
  }, [])

  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(null)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null)
    }
    // focus moves with the menu, so a keyboard user lands inside it immediately
    const frame = requestAnimationFrame(() => {
      menuRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    })
    // focus that leaves the menu means the user moved on: the menu should not linger
    const onFocusIn = (event: FocusEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenu(null)
    }
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    document.addEventListener('focusin', onFocusIn)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('focusin', onFocusIn)
    }
  }, [menu])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLowerCase() === 'n') {
        // "New session" means the launch screen: the same hero the app opens on
        event.preventDefault()
        newSession()
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        slashOrigin.current = null
        setPaletteFocus(undefined)
        setPaletteOpen(true)
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'b') {
        event.preventDefault()
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // keeps programmatic palette triggers working even without a dedicated toolbar button
  useEffect(() => {
    const open = () => {
      slashOrigin.current = null
      setPaletteFocus(undefined)
      setPaletteOpen(true)
    }
    window.addEventListener('mochi:palette', open)
    return () => window.removeEventListener('mochi:palette', open)
  }, [])


  const paletteItems = useMemo(
    () => [
      { id: 'new-session', label: 'New session', group: 'Action', hint: 'Ctrl N' },
      { id: 'extensions', label: 'Extensions', group: 'Action', hint: '' },
      { id: 'settings', label: 'Settings', group: 'Action', hint: '' },
      { id: 'reindex', label: 'Rescan sessions', group: 'Action', hint: '' },
      {
        id: 'toggle-sidebar',
        label: sidebar ? 'Hide sidebar' : 'Show sidebar',
        group: 'Action',
        hint: 'Ctrl B',
      },
      ...(chrome.state === 'running' || chrome.state === 'approval'
        ? [{ id: 'stop-run', label: 'Stop the run', group: 'Action', hint: '' }]
        : []),
      ...(chrome.state === 'approval'
        ? [{ id: 'show-approval', label: 'Show approval request', group: 'Action', hint: '' }]
        : []),
      ...(chrome.state === 'error'
        ? [{ id: 'retry-run', label: 'Retry last prompt', group: 'Action', hint: '' }]
        : []),
      ...paletteSkills.map((skill) => ({
        id: `skill:${skill.name}`,
        label: skill.name,
        group: 'Skill',
        hint: 'insert',
      })),
      ...rows.map((row) => ({
        id: `session:${row.path}`,
        label: sessionLabel(row),
        group: 'Session',
      })),
    ],
    [rows, chrome.state, paletteSkills, sidebar],
  )

  const closePalette = () => {
    const origin = slashOrigin.current
    setPaletteOpen(false)
    slashOrigin.current = null
    setPaletteFocus(undefined)
    if (origin?.isConnected) requestAnimationFrame(() => origin.focus())
  }

  const pickPalette = (id: string) => {
    const origin = slashOrigin.current
    slashOrigin.current = null
    setPaletteFocus(undefined)
    setPaletteOpen(false)
    if (id.startsWith('skill:')) {
      insertSlash(`/${id.slice('skill:'.length)} `, origin)
      return
    }
    if (id === 'new-session') {
      newSession()
      return
    }
    if (id === 'settings') {
      location.hash = '#/settings'
      return
    }
    if (id === 'extensions') {
      location.hash = '#/extensions'
      return
    }
    if (id === 'reindex') {
      invalidate()
      void ensureIndex(true)
      return
    }
    if (id === 'toggle-sidebar') return toggleSidebar()
    if (id === 'stop-run') return window.dispatchEvent(new CustomEvent('mochi:stop'))
    if (id === 'show-approval') return window.dispatchEvent(new CustomEvent('mochi:approval'))
    if (id === 'retry-run') return window.dispatchEvent(new CustomEvent('mochi:retry'))
    if (id.startsWith('session:')) {
      location.hash = `#/?session=${encodeURIComponent(id.slice('session:'.length))}`
    }
  }

  const toggleSidebar = () => {
    setSidebarTouched(true)
    setSidebar((open) => {
      writeSidebarOpen(!open)
      return !open
    })
  }

  /** Deleting is irreversible enough to deserve a second click, so the menu turns into a question. */
  const askDelete = (x: number, y: number, path: string) => {
    setMenu({
      x,
      y,
      title: 'Delete this session?',
      items: [
        {
          label: 'Move to Recycle Bin',
          icon: 'trash',
          danger: true,
          run: () => void removeSession(path),
        },
        { label: 'Keep it', icon: 'x', run: () => {} },
      ],
    })
  }

  const removeSession = async (path: string) => {
    try {
      await invoke('session_delete', { path })
    } catch (error) {
      notify(`Could not delete that session — ${String(error)}`, 'warn')
      return
    }
    // A tab or a "Continue" chip pointing at a deleted transcript would open onto nothing.
    closeTab(path)
    forgetLastSession(path)
    if (activeSession === path) location.hash = '#/'
    invalidate()
    await ensureIndex(true)
    notify('Session deleted — it is in the Recycle Bin', 'info')
  }

  return (
    <>
      <BackgroundMedia />
      <BackgroundCanvas />
      <WallpaperEngineSync />
      <div class={`app${sidebar ? '' : ' sb-hidden'}${sidebarTouched ? ' sb-anim' : ''}`}>
      <IconSprite />

      <aside class={`sidebar${entering ? ' entering' : ''}`}>
        <div class="sb-top">
          <button class="brand" title="Home" onClick={newSession}>
            <Icon name="mark" size={16} />
            <span class="brand-name">Mochi</span>
          </button>
          <div class="win-nav">
            <button class="wbtn" aria-label="Back" title="Back" onClick={() => history.back()}>
              <Icon name="arrleft" size={14} />
            </button>
            <button class="wbtn" aria-label="Forward" title="Forward" onClick={() => history.forward()}>
              <Icon name="arrright" size={14} />
            </button>
          </div>
        </div>

        <div class="sb-search">
          <Icon name="search" size={12} />
          <input
            ref={searchRef}
            type="search"
            value={query}
            placeholder="Search sessions"
            aria-label="Search sessions"
            onInput={(event) => {
              setQuery((event.currentTarget as HTMLInputElement).value)
              setCursor(-1)
            }}
            onKeyDown={(event) => {
              // some synthetic key paths update the value without a DOM input event
              const typed = (event.currentTarget as HTMLInputElement).value
              if (typed !== query) {
                setQuery(typed)
                setCursor(-1)
              }
              if (event.key === 'Escape') {
                setQuery('')
                setCursor(-1)
                ;(event.currentTarget as HTMLInputElement).blur()
                return
              }
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                if (flat.length === 0) return
                const step = event.key === 'ArrowDown' ? 1 : -1
                setCursor((index) => {
                  const next = index < 0 ? (step > 0 ? 0 : flat.length - 1) : index + step
                  return Math.max(0, Math.min(flat.length - 1, next))
                })
                return
              }
              if (event.key === 'Enter' && cursor >= 0 && flat[cursor]) {
                event.preventDefault()
                location.hash = `#/?session=${encodeURIComponent(flat[cursor].path)}`
              }
            }}
          />
          {query && (
            <button
              class="sb-clear"
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                setQuery('')
                setCursor(-1)
                searchRef.current?.focus()
              }}
            >
              <Icon name="x" size={11} />
            </button>
          )}
        </div>

        <nav class="sb-scroll" ref={navRef} aria-label="Sessions">
          <button
            class="nav-item"
            onClick={() => {
              mark('new-session-click', { visibility: document.visibilityState, rows: rows.length })
              newSession()
            }}
          >
            <Icon name="plus" size={14} />
            <span>New session</span>
            <span class="kbd">Ctrl N</span>
          </button>

          <a
            class={`nav-item${hash.startsWith('#/extensions') ? ' active' : ''}`}
            href="#/extensions"
            aria-current={hash.startsWith('#/extensions') ? 'page' : undefined}
          >
            <Icon name="grid" size={14} />
            <span>Extensions</span>
          </a>

          <div class="sb-label">Projects</div>

          {ordered.length === 0 && (
            <div class="empty-note">{needle ? 'No match' : 'No projects yet'}</div>
          )}

          {ordered.map((project, projectIndex) => {
            const isPinned = pinned.includes(project.key)
            // default: pinned rows and the first three projects open, the rest folded
            const isCollapsed =
              collapsed[project.key] ??
              (!isPinned && projectIndex >= 3 && activeProjectKey !== project.key)
            const showProjectMenu = (x: number, y: number) =>
              setMenu({
                x,
                y,
                title: project.name,
                items: [
                  {
                    label: 'New session here',
                    icon: 'plus',
                    run: () => {
                      location.hash = `#/?cwd=${encodeURIComponent(project.key)}`
                    },
                  },
                  {
                    label: pinned.includes(project.key) ? 'Unpin project' : 'Pin project',
                    icon: 'pin',
                    run: () => togglePin(project.key),
                  },
                  {
                    label: 'Copy path',
                    icon: 'copy',
                    run: () => void navigator.clipboard.writeText(project.key),
                  },
                ],
              })
            return (
            <div key={project.key} class="project-group">
              <div
                class={`srow project${activeProjectKey === project.key ? ' active' : ''}`}
                style={`--i:${projectIndex + 4}; --hue:${projectHue(project.name)}`}
                onContextMenu={(event) => {
                  event.preventDefault()
                  showProjectMenu(event.clientX, event.clientY)
                }}
              >
                <button
                  class={`pin${isPinned ? ' on' : ''}`}
                  aria-pressed={isPinned}
                  aria-label={`${isPinned ? 'Unpin' : 'Pin'} ${project.name}`}
                  title={`${isPinned ? 'Unpin' : 'Pin'} ${project.name}`}
                  onClick={() => togglePin(project.key)}
                >
                  <Icon name="pin" size={12} />
                </button>
                <div class="row-main">
                  <button
                    class="twist"
                    aria-expanded={!isCollapsed}
                    aria-label={`${isCollapsed ? 'Expand' : 'Collapse'} ${project.name}`}
                    title={`${isCollapsed ? 'Expand' : 'Collapse'} ${project.name}`}
                    onClick={() => toggleProject(project.key)}
                  >
                    <Icon name={isCollapsed ? 'chevright' : 'chevdown'} size={12} />
                  </button>
                  <a class="project-link" href={`#/?project=${encodeURIComponent(project.key)}`} title={`Continue ${project.key}`}>
                    <Icon name="folder" size={14} />
                    <span class="name">{project.name}</span>
                  </a>
                </div>
                <span class="meta">{project.count}</span>
                <button
                  class="row-more"
                  aria-label={`Actions for ${project.name}`}
                  title="Actions"
                  onClick={(event) => {
                    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                    showProjectMenu(rect.right - 8, rect.bottom + 4)
                  }}
                >
                  <Icon name="dots" size={14} />
                </button>
              </div>
              {!isCollapsed && (() => {
                const all = dedupe(project.rows)
                const list = showAll[project.key] ? all : all.slice(0, 3)
                const byDay = dayGroups(list.map((group) => group.row))
                const buckets = byDay.length > 1 ? byDay : [{ label: '', rows: list.map((group) => group.row) }]
                return buckets.map((bucket) => (
                  <div key={`${project.key}-${bucket.label || 'all'}`}>
                    {bucket.label && <div class="srow day">{bucket.label}</div>}
                    {bucket.rows.map((row) => (
                      <div
                        key={row.path}
                        style={`--i:${projectIndex + 5}`}
                        class={`srow child${activeSession === row.path ? ' active' : ''}${
                          cursor >= 0 && flat[cursor]?.path === row.path ? ' cursor' : ''
                        }`}
                        onContextMenu={(event) => {
                          event.preventDefault()
                          setMenu({
                            x: event.clientX,
                            y: event.clientY,
                            title: sessionLabel(row),
                            items: [
                              {
                                label: 'Continue',
                                icon: 'arrright',
                                run: () => {
                                  location.hash = `#/?session=${encodeURIComponent(row.path)}`
                                },
                              },
                              ...(row.cwd
                                ? [
                                    {
                                      label: 'New session here',
                                      icon: 'plus',
                                      run: () => {
                                        location.hash = `#/?cwd=${encodeURIComponent(row.cwd!)}`
                                      },
                                    },
                                  ]
                                : []),
                              {
                                label: 'Copy path',
                                icon: 'copy',
                                run: () => void navigator.clipboard.writeText(row.path),
                              },
                              {
                                label: 'Delete session',
                                icon: 'trash',
                                danger: true,
                                keepOpen: true,
                                run: () => askDelete(event.clientX, event.clientY, row.path),
                              },
                            ],
                          })
                        }}
                      >
                        <a
                          class="row-hit"
                          href={`#/?session=${encodeURIComponent(row.path)}`}
                          title={`${sessionLabel(row)} — ${row.cwd ?? row.path}`}
                        >
                          <SessionDot state={runStates[row.path]} />
                          <span class="name">{highlight(sessionLabel(row), needle)}</span>
                        </a>
                        <span
                          class={`meta${Date.now() - row.modifiedMs < 15 * 60_000 ? ' fresh' : ''}`}
                        >
                          {relativeTime(row.modifiedMs)}
                        </span>
                        <button
                          class="row-more"
                          aria-label={`Actions for ${sessionLabel(row)}`}
                          title="Actions"
                          onClick={(event) => {
                            const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                            setMenu({
                              x: rect.right - 8,
                              y: rect.bottom + 4,
                              title: sessionLabel(row),
                              items: [
                                {
                                  label: 'Continue',
                                  icon: 'arrright',
                                  run: () => {
                                    location.hash = `#/?session=${encodeURIComponent(row.path)}`
                                  },
                                },
                                ...(row.cwd
                                  ? [
                                      {
                                        label: 'New session here',
                                        icon: 'plus',
                                        run: () => {
                                          location.hash = `#/?cwd=${encodeURIComponent(row.cwd!)}`
                                        },
                                      },
                                    ]
                                  : []),
                                {
                                  label: 'Copy path',
                                  icon: 'copy',
                                  run: () => void navigator.clipboard.writeText(row.path),
                                },
                                {
                                  label: 'Copy title',
                                  icon: 'copy',
                                  run: () => void navigator.clipboard.writeText(sessionLabel(row)),
                                },
                                {
                                  label: 'Delete session',
                                  icon: 'trash',
                                  danger: true,
                                  keepOpen: true,
                                  run: () => askDelete(rect.right - 8, rect.bottom + 4, row.path),
                                },
                              ],
                            })
                          }}
                        >
                          <Icon name="dots" size={14} />
                        </button>
                      </div>
                    ))}
                  </div>
                ))
              })()}
              {!isCollapsed && project.rows.length > 3 && (
                <button
                  class="srow more"
                  aria-expanded={!!showAll[project.key]}
                  onClick={() =>
                    setShowAll((previous) => {
                      const next = { ...previous, [project.key]: !previous[project.key] }
                      writeShowAll(next)
                      return next
                    })
                  }
                >
                  <Icon name={showAll[project.key] ? 'chevdown' : 'chevright'} size={12} />
                  <span class="name">
                    {showAll[project.key] ? 'Show less' : `Show ${project.rows.length - 3} more`}
                  </span>
                </button>
              )}
            </div>
            )
          })}

          <div class="sb-label">
            Tasks{' '}
            <span class={`count${chrome.state === 'approval' ? ' alert' : ''}`}>{working ? 1 : 0}</span>
          </div>
          {working ? (
            chrome.state === 'approval' ? (
              <button
                class="srow child task-row needs-you"
                title="Show the approval request"
                onClick={() => window.dispatchEvent(new CustomEvent('mochi:approval'))}
              >
                <svg class="spin" viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#i-load" />
                </svg>
                <span class="name">{chrome.title || 'Current session'}</span>
                <span class="meta">needs you</span>
              </button>
            ) : (
              <div class="srow child task-row">
                <svg class="spin" viewBox="0 0 24 24" aria-hidden="true">
                  <use href="#i-load" />
                </svg>
                <span class="name">{chrome.title || 'Current session'}</span>
                <span class="meta">running</span>
              </div>
            )
          ) : (
            <div class="empty-note">No running tasks</div>
          )}
        </nav>

        {menu && (
          <div
            class="ctx"
            ref={menuRef}
            style={`left:${menu.x}px; top:${menu.y}px`}
            role="menu"
            onMouseDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              const items = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
              if (items.length === 0) return
              const at = items.indexOf(document.activeElement as HTMLButtonElement)
              if (event.key === 'ArrowDown') {
                event.preventDefault()
                items[(at + 1) % items.length].focus()
              } else if (event.key === 'ArrowUp') {
                event.preventDefault()
                items[(at - 1 + items.length) % items.length].focus()
              } else if (event.key === 'Home') {
                event.preventDefault()
                items[0].focus()
              } else if (event.key === 'End') {
                event.preventDefault()
                items[items.length - 1].focus()
              }
            }}
          >
            <div class="ctx-head">{menu.title}</div>
            {menu.items.map((item) => (
              <button
                key={item.label}
                role="menuitem"
                class={item.danger ? 'danger' : ''}
                onClick={() => {
                  item.run()
                  if (!item.keepOpen) setMenu(null)
                }}
              >
                <Icon name={item.icon} size={12} />
                {item.label}
              </button>
            ))}
          </div>
        )}


        <div class="sb-foot">
          <span class="avatar" aria-hidden="true">M</span>
          <span class="who">{rows.length > 0 ? `${rows.length} sessions` : 'local'}</span>
          <a class="wbtn" href="#/settings" aria-label="Settings" title="Settings">
            <Icon name="sliders" size={14} />
          </a>
        </div>
      </aside>

      {busy && (
        <div class="busy" role="status" aria-live="polite">
          <svg class="spin" viewBox="0 0 24 24" aria-hidden="true">
            <use href="#i-load" />
          </svg>
          <span>{busy}</span>
        </div>
      )}

      <CelebrationLayer />

      <CommandPalette
        open={paletteOpen}
        items={paletteItems}
        initialGroup={paletteFocus}
        onPick={pickPalette}
        onClose={closePalette}
        emptyHint="No matching session, skill, or action"
      />

      <main class="main">
        <TitleBar
          title={chrome.title}
          project={chrome.project}
          subtitle={chrome.subtitle}
          state={chrome.state}
          since={chrome.since}
          stopping={chrome.stopping}
          pending={chrome.pending}
          tool={chrome.tool}
          dirty={chrome.dirty}
          inspectorOpen={inspector.open}
          inspectorAvailable={inspector.available}
          onToggleInspector={inspector.toggle}
          sidebarOpen={sidebar}
          onToggleSidebar={toggleSidebar}
          note={
            openTabs.length === 0 && chrome.title === 'Workspace' && elapsedMs !== null
              ? `${elapsedMs} ms scan`
              : undefined
          }
          tabs={
            openTabs.length > 0 ? (
              <div class="tabstrip" role="tablist" aria-label="Open sessions">
                {openTabs.map((tab) => {
                  const row = rows.find((candidate) => candidate.path === tab.path)
                  const label = row ? sessionLabel(row) : tab.label
                  const on = activeSession === tab.path
                  return (
                    <div key={tab.path} class={`tab${on ? ' on' : ''}`} role="tab" aria-selected={on}>
                      <a
                        class="tab-hit"
                        href={`#/?session=${encodeURIComponent(tab.path)}`}
                        title={tab.path}
                      >
                        {label}
                      </a>
                      <button
                        class="tab-x"
                        aria-label={`Close ${label}`}
                        title="Close"
                        onClick={() => {
                          const neighbour = neighbourOf(tab.path)
                          closeTab(tab.path)
                          if (on) {
                            location.hash = neighbour
                              ? `#/?session=${encodeURIComponent(neighbour.path)}`
                              : '#/'
                          }
                        }}
                      >
                        <Icon name="x" size={11} />
                      </button>
                    </div>
                  )
                })}
              </div>
            ) : undefined
          }
        />
        <div class="canvas">{props.children}</div>
      </main>

      </div>
      <ToastHost />
    </>
  )
}
