import { useEffect, useState } from 'preact/hooks'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { PhysicalSize } from '@tauri-apps/api/dpi'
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
    const saved = localStorage.getItem('mochi.window-size')
    if (saved) {
      const [width, height] = saved.split('x').map(Number)
      if (width > 600 && height > 400) {
        // the window may not accept a size before it is mapped; retry a couple of times
        const apply = (attempt: number) => {
          appWindow
            .setSize(new PhysicalSize(width, height))
            .then(() => appWindow.innerSize())
            .then((size) => {
              if (Math.abs(size.width - width) > 40 && attempt < 3) {
                setTimeout(() => apply(attempt + 1), 400)
              }
            })
            .catch(() => {})
        }
        setTimeout(() => apply(1), 300)
      }
    }
    // poll rather than trust resize events: external resizes and DPI changes are easy to miss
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
      onDblClick={(event) => {
        const target = event.target as HTMLElement
        if (target.closest('[data-caption]')) return
        act('maximize')
      }}
    >
      <div class="crumbs" data-tauri-drag-region>
        {props.project && (
          <>
            <span class="titlebar-path" title={props.subtitle}>
              {props.project}
            </span>
            <span class="sep">/</span>
          </>
        )}
        <span class="here titlebar-title">{props.title}</span>
        {props.dirty && <span class="dot run" title="Unsaved draft" />}
        {props.note && <span class="tb-note">{props.note}</span>}
      </div>

      {pill}

      <div class="tb-right" data-caption>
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
