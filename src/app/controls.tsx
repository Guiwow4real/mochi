import { useCallback, useEffect, useId, useRef, useState } from 'preact/hooks'
import type { ComponentChildren } from 'preact'

/**
 * The four hand-written interactive controls (decision 2026-11-28).
 * Each one carries its ARIA contract inline; nothing else in the app may invent
 * keyboard behaviour. Overlays (dialog, menu) use platform `dialog` / `popover`.
 */

export type Option = { value: string; label: string; hint?: string }

/* ------------------------------------------------------------------ */
/* 1 · Combobox — WAI-ARIA 1.2 combobox with listbox popup            */
/* ------------------------------------------------------------------ */
export function Combobox(props: {
  label: string
  options: Option[]
  value: string
  onChange: (value: string) => void
  placeholder?: string
  testId?: string
  /** Accessories that belong on the input's own line (chips, counters, unit labels). */
  trailing?: ComponentChildren
}) {
  const id = useId()
  const listId = `${id}-list`
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  const filtered = query
    ? props.options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase()))
    : props.options
  const current = props.options.find((o) => o.value === props.value)
  const visible = filtered.slice(0, 8)
  const activeOption = visible[Math.min(active, visible.length - 1)]

  const commit = useCallback(
    (option: Option | undefined) => {
      if (!option) return
      props.onChange(option.value)
      setQuery('')
      setOpen(false)
      inputRef.current?.focus()
    },
    [props],
  )

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setActive((i) => {
        const next = event.key === 'ArrowDown' ? i + 1 : i - 1
        return Math.max(0, Math.min(visible.length - 1, next))
      })
      return
    }
    if (event.key === 'Enter' && open) {
      event.preventDefault()
      commit(activeOption)
      return
    }
    if (event.key === 'Escape') {
      // close popup first, clear filter second — never both at once
      if (open) {
        event.preventDefault()
        setOpen(false)
        setQuery('')
      } else if (query) {
        setQuery('')
      }
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      if (open) {
        event.preventDefault()
        setActive(event.key === 'Home' ? 0 : visible.length - 1)
      }
    }
  }

  return (
    <div class="combo" data-testid={props.testId}>
      <label class="lbl" for={id}>{props.label}</label>
      <div class="combo-row">
        <input
          id={id}
          ref={inputRef}
          class="combo-input"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && activeOption ? `${id}-${activeOption.value}` : undefined}
          value={open ? query : (current?.label ?? '')}
          placeholder={props.placeholder ?? 'Search…'}
          onFocus={() => setOpen(true)}
          onInput={(e) => {
            setQuery((e.target as HTMLInputElement).value)
            setActive(0)
            setOpen(true)
          }}
          onKeyDown={onKeyDown}
          onBlur={() => window.setTimeout(() => setOpen(false), 120)}
        />
        {props.trailing}
        <span class="combo-value t-mono" data-testid="combo-value">{props.value || '—'}</span>
      </div>
      {open && visible.length > 0 && (
        <ul class="combo-list" role="listbox" id={listId} data-testid="combo-list">
          {visible.map((option, index) => (
            <li
              key={option.value}
              id={`${id}-${option.value}`}
              role="option"
              aria-selected={index === active}
              class={`combo-option${index === active ? ' active' : ''}`}
              onMouseDown={(e) => {
                e.preventDefault()
                commit(option)
              }}
            >
              <span>{option.label}</span>
              {option.hint && <span class="combo-hint t-mono">{option.hint}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 2 · Tabs — roving tabindex, arrow-key navigation                     */
/* ------------------------------------------------------------------ */
export function Tabs(props: { tabs: string[]; value: string; onChange: (tab: string) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([])
  const index = Math.max(0, props.tabs.indexOf(props.value))

  const move = (delta: number) => {
    const next = (index + delta + props.tabs.length) % props.tabs.length
    props.onChange(props.tabs[next])
    refs.current[next]?.focus()
  }

  return (
    <div class="tabs" role="tablist" aria-label="Inspector" data-testid="tabs">
      {props.tabs.map((tab, i) => (
        <button
          key={tab}
          ref={(el) => { refs.current[i] = el }}
          role="tab"
          id={`tab-${tab}`}
          aria-selected={tab === props.value}
          aria-controls={`panel-${tab}`}
          tabIndex={tab === props.value ? 0 : -1}
          class={`tab${tab === props.value ? ' selected' : ''}`}
          onClick={() => props.onChange(tab)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowRight') { e.preventDefault(); move(1) }
            if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1) }
            if (e.key === 'Home') { e.preventDefault(); props.onChange(props.tabs[0]) }
            if (e.key === 'End') { e.preventDefault(); props.onChange(props.tabs[props.tabs.length - 1]) }
          }}
        >
          {tab}
        </button>
      ))}
      <div role="tabpanel" id={`panel-${props.value}`} aria-labelledby={`tab-${props.value}`} class="tabs-panel">
        {props.value} panel
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 3 · Windowed list — fixed-height rows, no library                   */
/* ------------------------------------------------------------------ */
export function WindowedRows(props: {
  count: number
  rowHeight: number
  height: number
  renderRow: (index: number) => ComponentChildren
  testId?: string
  header?: ComponentChildren
}) {
  const [scrollTop, setScrollTop] = useState(0)
  const overscan = 4
  const first = Math.max(0, Math.floor(scrollTop / props.rowHeight) - overscan)
  const visible = Math.ceil(props.height / props.rowHeight) + overscan * 2
  const last = Math.min(props.count, first + visible)

  return (
    <div
      class="vlist"
      style={{ height: `${props.height}px` }}
      data-testid={props.testId}
      onScroll={(e) => setScrollTop((e.target as HTMLElement).scrollTop)}
    >
      {props.header && <div class="vlist-header">{props.header}</div>}
      <div style={{ height: `${props.count * props.rowHeight}px`, position: 'relative' }}>
        {Array.from({ length: last - first }, (_, n) => {
          const index = first + n
          return (
            <div
              key={index}
              data-testid="vrow"
              data-index={index}
              style={{
                position: 'absolute',
                top: `${index * props.rowHeight}px`,
                left: '0px',
                right: '0px',
                height: `${props.rowHeight}px`,
              }}
            >
              {props.renderRow(index)}
            </div>
          )
        })}
      </div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* 4 · Command palette — dialog + roving listbox, reuses Combobox rules */
/* ------------------------------------------------------------------ */
export function CommandPalette(props: {
  open: boolean
  items: Array<{ id: string; label: string; group: string; hint?: string }>
  /** Slash opens the palette for skills, so start on that group once it loads. */
  initialGroup?: string
  onPick: (id: string) => void
  onClose: () => void
  /** What the list says when nothing matches; the fixture teaches prompts, the shell navigates. */
  emptyHint?: string
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (props.open && !dialog.open) dialog.showModal()
    if (!props.open && dialog.open) dialog.close()
    if (props.open) {
      setQuery('')
      const index = props.initialGroup
        ? props.items.findIndex((item) => item.group === props.initialGroup)
        : 0
      setActive(Math.max(0, index))
    }
  }, [props.open])

  // search the whole palette row, not just the label: "ctrl n" finds New session and
  // "action" narrows to the action group
  const needle = query.trim().toLowerCase()
  const matches = props.items.filter((i) =>
    needle === ''
      ? true
      : [i.label, i.group, i.hint ?? ''].some((field) => field.toLowerCase().includes(needle)),
  )
  const visible = matches.slice(0, 12)

  useEffect(() => {
    if (!props.open || !props.initialGroup) return
    const index = visible.findIndex((item) => item.group === props.initialGroup)
    if (index >= 0) setActive(index)
  }, [props.open, props.initialGroup, props.items])

  return (
    <dialog
      ref={dialogRef}
      class="palette"
      data-testid="palette"
      onCancel={(e) => { e.preventDefault(); props.onClose() }}
      onClick={(e) => { if (e.target === dialogRef.current) props.onClose() }}
    >
      <input
        class="palette-input"
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={visible[active] ? `pm-${visible[active].id}` : undefined}
        placeholder="Search sessions, skills, actions…"
        value={query}
        spellcheck={false}
        autocomplete="off"
        onInput={(e) => { setQuery((e.target as HTMLInputElement).value); setActive(0) }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(visible.length - 1, i + 1)) }
          if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(0, i - 1)) }
          if (e.key === 'Enter' && visible[active]) { e.preventDefault(); props.onPick(visible[active].id) }
          if (e.key === 'Escape') { e.preventDefault(); props.onClose() }
        }}
      />
      <ul id="palette-list" role="listbox" class="palette-list">
        {visible.map((item, i) => (
          <li key={item.id} role="presentation">
            {(i === 0 || visible[i - 1].group !== item.group) && (
              <div class="palette-section" role="presentation">{item.group}</div>
            )}
            <div
              id={`pm-${item.id}`}
              role="option"
              aria-selected={i === active}
              class={`palette-item${i === active ? ' active' : ''}`}
              onMouseDown={(e) => { e.preventDefault(); props.onPick(item.id) }}
            >
              <span>{item.label}</span>
              {item.hint && <span class="palette-hint">{item.hint}</span>}
            </div>
          </li>
        ))}
        {visible.length === 0 && (
          <li class="palette-empty">{props.emptyHint ?? 'No match — press Enter to send as a prompt'}</li>
        )}
      </ul>
    </dialog>
  )
}
