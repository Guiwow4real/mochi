import type { ComponentChildren } from 'preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { open as openFolderDialog } from '@tauri-apps/plugin-dialog'
import { Icon, IconSprite } from './icons'
import { CommandPalette } from './controls'
import { TitleBar } from './TitleBar'
import { dayGroups, relativeTime, sessionLabel } from './sessionMeta'
import { ensureIndex, invalidate, useSessionStore } from './sessionStore'
import { readCollapsed, readPinned, writeCollapsed, writePinned } from './memory'
import { useChrome } from './chromeStore'
import { useBusyLabel } from './busy'
import { mark } from './diag'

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
type MenuItem = { label: string; icon: string; run: () => void }
type MenuState = { x: number; y: number; title: string; items: MenuItem[] } | null

export function Shell(props: { children: ComponentChildren }) {
  const chrome = useChrome()
  const busy = useBusyLabel()
  const working = chrome.state === 'running' || chrome.state === 'approval'
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(-1)
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => readCollapsed())
  const [pinned, setPinned] = useState<string[]>(() => readPinned())
  const [showAll, setShowAll] = useState<Record<string, boolean>>({})
  const [menu, setMenu] = useState<MenuState>(null)
  // timestamps are pure derivations; a heartbeat re-derives them as minutes pass
  const [, setClockTick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => setClockTick((tick) => tick + 1), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  const [newOpen, setNewOpen] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [entering, setEntering] = useState(() => !hasEnteredOnce)
  useEffect(() => {
    hasEnteredOnce = true
  }, [])
  const navRef = useRef<HTMLElement>(null)
  const { projects, rows, loading, elapsedMs } = useSessionStore()

  const hash = typeof location !== 'undefined' ? location.hash || '#/' : '#/'
  const params = new URLSearchParams(hash.split('?')[1] ?? '')
  const activeProject = params.get('project')
  const activeSession = params.get('session')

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
    // Follow parentSession links up to the conversation's oldest file and key by it:
    // every file of one resumed conversation collapses onto the same group. A link is
    // either an absolute path or a bare session id; missing targets (older files
    // outside this page) leave the row keyed by itself.
    const rootOf = (row: (typeof rows)[number]): string => {
      let current = row
      for (let guard = 0; current.parentSession && guard < 32; guard++) {
        const link = current.parentSession
        const parent = byPath.get(link) ?? [...byPath.values()].find((candidate) => candidate.sessionId === link)
        if (!parent) break
        current = parent
      }
      return current.path
    }
    for (const row of rows) {
      const label = sessionLabel(row)
      const key = label === 'Untitled' ? `untitled:${row.path}` : `chain:${rootOf(row)}`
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
    if (!activeProject) return
    setCollapsed((previous) => {
      if (!previous[activeProject]) return previous
      const next = { ...previous, [activeProject]: false }
      writeCollapsed(next)
      return next
    })
  }, [activeProject])

  useEffect(() => {
    navRef.current?.querySelector('.srow.active')?.scrollIntoView({ block: 'nearest' })
  }, [activeSession, activeProject])

  useEffect(() => {
    if (!newOpen) return
    mark('new-session-open')
    requestAnimationFrame(() => mark('new-session-frame'))
    const timer = window.setTimeout(() => mark('new-session-settled'), 50)
    return () => window.clearTimeout(timer)
  }, [newOpen])

  useEffect(() => {
    if (!newOpen) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setNewOpen(false)
        return
      }
      // keep Tab inside the sheet: it is the only modal surface that is not a native <dialog>
      if (event.key === 'Tab') {
        const card = document.querySelector('.sheet-card')
        const items = card
          ? [...card.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href]')].filter(
              (node) => !node.hasAttribute('disabled'),
            )
          : []
        if (items.length === 0) return
        const first = items[0]
        const last = items[items.length - 1]
        const active = document.activeElement as HTMLElement | null
        if (event.shiftKey && (active === first || !card?.contains(active))) {
          event.preventDefault()
          last.focus()
        } else if (!event.shiftKey && (active === last || !card?.contains(active))) {
          event.preventDefault()
          first.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey)
    const focus = window.setTimeout(() => {
      document.querySelector<HTMLButtonElement>('.sheet .new-row')?.focus()
    }, 0)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(focus)
    }
  }, [newOpen])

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
    document.addEventListener('mousedown', close)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', close)
      document.removeEventListener('keydown', onKey)
    }
  }, [menu])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key.toLowerCase() === 'n') {
        event.preventDefault()
        setNewOpen(true)
      }
      if (event.ctrlKey && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // the composer's Commands button lives in another component; one event keeps the wiring visible
  useEffect(() => {
    const open = () => setPaletteOpen(true)
    window.addEventListener('mochi:palette', open)
    return () => window.removeEventListener('mochi:palette', open)
  }, [])

  const paletteItems = useMemo(
    () => [
      { id: 'new-session', label: 'New session', group: 'Action', hint: 'Ctrl N' },
      { id: 'settings', label: 'Settings', group: 'Action', hint: '' },
      { id: 'reindex', label: 'Rescan sessions', group: 'Action', hint: '' },
      ...(chrome.state === 'running' || chrome.state === 'approval'
        ? [{ id: 'stop-run', label: 'Stop the run', group: 'Action', hint: '' }]
        : []),
      ...(chrome.state === 'approval'
        ? [{ id: 'show-approval', label: 'Show approval request', group: 'Action', hint: '' }]
        : []),
      ...(chrome.state === 'error'
        ? [{ id: 'retry-run', label: 'Retry last prompt', group: 'Action', hint: '' }]
        : []),
      ...rows.map((row) => ({
        id: `session:${row.path}`,
        label: sessionLabel(row),
        group: 'Session',
      })),
    ],
    [rows, chrome.state],
  )

  const pickPalette = (id: string) => {
    setPaletteOpen(false)
    if (id === 'new-session') return setNewOpen(true)
    if (id === 'settings') {
      location.hash = '#/settings'
      return
    }
    if (id === 'reindex') {
      invalidate()
      void ensureIndex(true)
      return
    }
    if (id === 'stop-run') return window.dispatchEvent(new CustomEvent('mochi:stop'))
    if (id === 'show-approval') return window.dispatchEvent(new CustomEvent('mochi:approval'))
    if (id === 'retry-run') return window.dispatchEvent(new CustomEvent('mochi:retry'))
    if (id.startsWith('session:')) {
      location.hash = `#/?session=${encodeURIComponent(id.slice('session:'.length))}`
    }
  }

  return (
    <div class="app">
      <IconSprite />

      <aside class={`sidebar${entering ? ' entering' : ''}`}>
        <div class="sb-top">
          <div class="brand">
            <Icon name="mark" size={16} />
            <span class="brand-name">Mochi</span>
          </div>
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
        </div>

        <nav class="sb-scroll" ref={navRef} aria-label="Sessions">
          <button
            class="nav-item"
            onClick={() => {
              mark('new-session-click', { visibility: document.visibilityState, rows: rows.length })
              setNewOpen(true)
            }}
          >
            <Icon name="plus" size={14} />
            <span>New session</span>
            <span class="kbd">Ctrl N</span>
          </button>

          <div class="sb-label">Projects</div>

          {ordered.length === 0 && (
            <div class="empty-note">{needle ? 'No match' : 'No projects yet'}</div>
          )}

          {ordered.map((project, projectIndex) => {
            const isPinned = pinned.includes(project.key)
            // default: pinned rows and the first three projects open, the rest folded
            const isCollapsed =
              collapsed[project.key] ??
              (!isPinned && projectIndex >= 3 && activeProject !== project.key)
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
                class={`srow project${activeProject === project.key ? ' active' : ''}`}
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
                const copiesOf = (path: string) => all.find((group) => group.row.path === path)?.copies ?? 1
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
                            ],
                          })
                        }}
                      >
                        <a
                          class="row-hit"
                          href={`#/?session=${encodeURIComponent(row.path)}`}
                          title={row.cwd ?? row.path}
                        >
                          <Icon name="file" size={12} />
                          <span class="name">{highlight(sessionLabel(row), needle)}</span>
                          {copiesOf(row.path) > 1 && (
                            <button
                              class="dup"
                              title={`${copiesOf(row.path)} files of this conversation — click to list them`}
                              onClick={(event) => {
                                event.preventDefault()
                                event.stopPropagation()
                                const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
                                const same = all
                                  .filter((group) => group.row.path !== row.path)
                                  .filter((group) => sessionLabel(group.row) === sessionLabel(row))
                                setMenu({
                                  x: rect.left,
                                  y: rect.bottom + 4,
                                  title: `${copiesOf(row.path)} copies of "${sessionLabel(row)}"`,
                                  items: [
                                    {
                                      label: 'This one',
                                      icon: 'check',
                                      run: () => {
                                        location.hash = `#/?session=${encodeURIComponent(row.path)}`
                                      },
                                    },
                                    ...same.map((group) => ({
                                      label: `Other copy · ${relativeTime(group.row.modifiedMs)}`,
                                      icon: 'file' as const,
                                      run: () => {
                                        location.hash = `#/?session=${encodeURIComponent(group.row.path)}`
                                      },
                                    })),
                                    {
                                      label: 'Copy all paths',
                                      icon: 'copy',
                                      run: () => {
                                        const paths = all
                                          .filter((group) => sessionLabel(group.row) === sessionLabel(row))
                                          .map((group) => group.row.path)
                                        void navigator.clipboard.writeText(paths.join('\n'))
                                      },
                                    },
                                  ],
                                })
                              }}
                            >
                              ×{copiesOf(row.path)}
                            </button>
                          )}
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
                    setShowAll((previous) => ({ ...previous, [project.key]: !previous[project.key] }))
                  }
                >
                  <Icon name={showAll[project.key] ? 'chevdown' : 'chevright'} size={12} />
                  <span class="name">
                    {showAll[project.key] ? 'Show less' : `Show all ${project.rows.length}`}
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
            style={`left:${menu.x}px; top:${menu.y}px`}
            role="menu"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div class="ctx-head">{menu.title}</div>
            {menu.items.map((item) => (
              <button
                key={item.label}
                role="menuitem"
                onClick={() => {
                  item.run()
                  setMenu(null)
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

      <CommandPalette
        open={paletteOpen}
        items={paletteItems}
        onPick={pickPalette}
        onClose={() => setPaletteOpen(false)}
        emptyHint="No matching session or action"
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
          dirty={chrome.dirty}
          note={elapsedMs !== null ? `${elapsedMs} ms scan` : undefined}
        />
        <div class="canvas">{props.children}</div>
      </main>

        {newOpen && (
          <div class="sheet" onClick={() => setNewOpen(false)}>
            <div
              class="sheet-card new-session"
              role="dialog"
              aria-modal="true"
              onClick={(event) => event.stopPropagation()}
            >
              <div class="dialog-head">
                <Icon name="plus" size={16} />
                <h2>New session</h2>
              </div>
              <div class="dialog-body">
                <p class="set-note">Pick the folder the agent should work in.</p>
                <div class="new-list">
                  <button
                    class="new-row pick"
                    onClick={async () => {
                      try {
                        const picked = await openFolderDialog({
                          directory: true,
                          multiple: false,
                          title: 'Choose the folder the agent works in',
                        })
                        if (typeof picked === 'string' && picked) {
                          location.hash = `#/?cwd=${encodeURIComponent(picked)}`
                          setNewOpen(false)
                        }
                      } catch {
                        /* the picker is a Tauri capability; a browser build simply has none */
                      }
                    }}
                  >
                    <Icon name="folder" size={14} />
                    <span class="name">Choose folder…</span>
                    <span class="meta">anywhere</span>
                  </button>
                  <div class="new-sep" />
                  {ordered.map((candidate) => (
                    <button
                      key={candidate.key}
                      class="new-row"
                      onClick={() => {
                        location.hash = `#/?cwd=${encodeURIComponent(candidate.key)}`
                        setNewOpen(false)
                      }}
                    >
                      <Icon name="folder" size={14} />
                      <span class="name">{candidate.name}</span>
                      <span class="meta">{candidate.count}</span>
                    </button>
                  ))}
                  {ordered.length === 0 && (
                    <div class="empty-note">{loading ? 'Indexing sessions…' : 'No projects indexed yet'}</div>
                  )}
                </div>
              </div>
              <div class="dialog-actions">
                <button class="b plain" onClick={() => setNewOpen(false)}>Cancel</button>
              </div>
            </div>
          </div>
        )}
    </div>
  )
}
