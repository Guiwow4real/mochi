import { useEffect, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { invoke } from '@tauri-apps/api/core'
import { Icon } from './icons'
import type { RunState } from './Shell'

/**
 * Custom title bar (Tauri frameless window).
 *
 * Windows conventions kept on purpose, because a caption strip is the one place where being
 * "different" costs the user muscle memory: 44px tall, caption buttons at the far right with
 * close rightmost, double-click on the drag region toggles maximise.
 *
 * Everything else is Mochi (Q §3): project / session breadcrumb on the left, one run pill, and
 * a hairline instead of a border.
 */

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

const CAPTION = {
  minimize: <path d="M2 5h6" />,
  maximize: <path d="M1.5 1.5h7v7h-7z" />,
  restore: <path d="M3 1.5h5.5V7M1.5 3H7v5.5H1.5z" />,
  close: <path d="M2 2l6 6M8 2l-6 6" />,
}

export function TitleBar(props: {
  title: string
  project?: string
  subtitle?: string
  state?: RunState
  since?: number
  stopping?: boolean
  pending?: number
  tool?: string
  dirty?: boolean
  note?: string
  inspectorOpen?: boolean
  inspectorAvailable?: boolean
  onToggleInspector?: () => void
  /** The sidebar's own switch lives here, so it is reachable when the sidebar is gone. */
  sidebarOpen?: boolean
  onToggleSidebar?: () => void
  /** Open session tabs live in the title bar itself, not in a second strip below it. */
  tabs?: ComponentChildren
}) {
  const [maximized, setMaximized] = useState(false)
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (props.state !== 'running' || !props.since) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [props.state, props.since])

  const elapsed = (() => {
    if (props.state !== 'running' || !props.since) return ''
    const seconds = Math.max(0, Math.round((now - props.since) / 1000))
    const minutes = Math.floor(seconds / 60)
    const hours = Math.floor(minutes / 60)
    const tail = `${String(minutes % 60).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`
    return hours > 0 ? `${hours}:${tail}` : `${minutes}:${String(seconds % 60).padStart(2, '0')}`
  })()

  // remember the window size: a desktop tool that always opens at the default is annoying
  useEffect(() => {
    if (!isTauri) return
    const appWindow = getCurrentWindow()
    // the size restore runs in main.tsx before the first render; this only remembers changes
    let last = ''
    const timer = setInterval(() => {
      appWindow
        .innerSize()
        .then(({ width, height }) => {
          if (width < 600 || height < 400) return
          const next = `${width}x${height}`
          if (next === last) return
          last = next
          localStorage.setItem('mochi.window-size', next)
        })
        .catch(() => {})
    }, 2000)
    return () => clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!isTauri) return
    const appWindow = getCurrentWindow()
    let unlisten: (() => void) | undefined
    appWindow.isMaximized().then(setMaximized)
    appWindow
      .onResized(() => {
        appWindow.isMaximized().then(setMaximized)
      })
      .then((fn) => {
        unlisten = fn
      })
    return () => unlisten?.()
  }, [])

  /** Start a native window drag from the title-bar background. The data attribute already
   *  covers most targets, but WebView2 can swallow mousedown on text nodes. */
  const beginDrag = (event: MouseEvent) => {
    if (!isTauri || event.button !== 0) return
    const target = event.target as HTMLElement
    if (target.closest('button, a, input, textarea, [data-caption], .tb-tabs .tab, .state')) return
    void invoke('window_drag').catch(() => {
      void getCurrentWindow().startDragging().catch(() => {})
    })
  }

  const act = (action: 'minimize' | 'maximize' | 'close') => {
    if (!isTauri) return
    const appWindow = getCurrentWindow()
    if (action === 'minimize') void appWindow.minimize()
    if (action === 'maximize') void appWindow.toggleMaximize()
    if (action === 'close') void appWindow.close()
  }

  const pill =
    props.state === 'running' ? (
      <button
        class="state"
        aria-live="polite"
        title={props.stopping ? 'Waiting for the engine to stop' : 'Stop the run'}
        onClick={() => {
          if (!props.stopping) window.dispatchEvent(new CustomEvent('mochi:stop'))
        }}
      >
        <span class="dot run" style="box-shadow:none" />
        {props.stopping ? 'Stopping…' : props.tool ? `Running · ${props.tool}` : 'Running'}
        {!props.stopping && elapsed && <span class="state-count">{elapsed}</span>}
      </button>
    ) : props.state === 'approval' ? (
      <button
        class="state warn"
        title="Show the approval request"
        onClick={() => window.dispatchEvent(new CustomEvent('mochi:approval'))}
      >
        <span class="dot warn" style="box-shadow:none" />
        Approval{props.pending ? <span class="state-count">{props.pending}</span> : null}
      </button>
    ) : props.state === 'error' ? (
      <button
        class="state err"
        title="Retry the last prompt"
        onClick={() => window.dispatchEvent(new CustomEvent('mochi:retry'))}
      >
        <span class="dot err" style="box-shadow:none" />
        Failed · retry
      </button>
    ) : null

  return (
    <header
      class={`titlebar${maximized ? ' maximized' : ''}`}
      data-tauri-drag-region
      onMouseDown={beginDrag}
      onDblClick={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('[data-caption]')) return
        act('maximize')
      }}
    >
      <button
        class={`wbtn sidebar-toggle${props.sidebarOpen ? ' on' : ''}`}
        data-caption
        aria-label="Toggle sidebar"
        aria-pressed={!!props.sidebarOpen}
        title={`${props.sidebarOpen ? 'Hide' : 'Show'} sidebar (Ctrl+B)`}
        onClick={props.onToggleSidebar}
      >
        <Icon name="panel" size={14} />
      </button>

      {!props.tabs && (
        <div class="crumbs" data-tauri-drag-region>
          {props.project && (
            <>
              <span class="titlebar-path" data-tauri-drag-region title={props.subtitle}>
                {props.project}
              </span>
              <span class="sep" data-tauri-drag-region>/</span>
            </>
          )}
          <span class="here titlebar-title" data-tauri-drag-region>{props.title}</span>
          {props.dirty && <span class="dot run" title="Unsaved draft" />}
          {props.note && <span class="tb-note" data-tauri-drag-region>{props.note}</span>}
        </div>
      )}

      {props.tabs && <div class="tb-tabs" data-tauri-drag-region>{props.tabs}</div>}
      {props.tabs && props.dirty && <span class="dot run" title="Unsaved draft" />}

      {pill}

      <div class="tb-right" data-caption>
        {props.inspectorAvailable && (
          <button
            class={`wbtn inspector-toggle${props.inspectorOpen ? ' on' : ''}`}
            data-caption
            aria-label="Toggle inspector"
            aria-pressed={props.inspectorOpen}
            title={props.inspectorOpen ? 'Hide inspector' : 'Show inspector'}
            onClick={() => props.onToggleInspector?.()}
          >
            <svg class="icon inspector-glyph" viewBox="0 0 16 16" aria-hidden="true">
              <rect x="1.5" y="2.5" width="13" height="11" rx="2" />
              <path d="M10 2.5v11" />
              <path class="inspector-glyph-fill" d="M10.5 3h2.5a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-2.5z" />
            </svg>
          </button>
        )}
        <button
          class="wbtn"
          data-caption
          aria-label="Minimize"
          title="Minimize"
          onClick={() => act('minimize')}
        >
          <svg class="icon" style="width:12px;height:12px" viewBox="0 0 10 10" aria-hidden="true">
            {CAPTION.minimize}
          </svg>
        </button>
        <button
          class="wbtn"
          data-caption
          aria-label={maximized ? 'Restore' : 'Maximize'}
          title={maximized ? 'Restore' : 'Maximize'}
          onClick={() => act('maximize')}
        >
          <svg class="icon" style="width:12px;height:12px" viewBox="0 0 10 10" aria-hidden="true">
            {maximized ? CAPTION.restore : CAPTION.maximize}
          </svg>
        </button>
        <button
          class="wbtn close"
          data-caption
          aria-label="Close"
          title="Close"
          onClick={() => act('close')}
        >
          <svg class="icon" style="width:12px;height:12px" viewBox="0 0 10 10" aria-hidden="true">
            {CAPTION.close}
          </svg>
        </button>
      </div>
    </header>
  )
}
