import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { invoke } from '@tauri-apps/api/core'
import { open as openDialog } from '@tauri-apps/plugin-dialog'
import { listen } from '@tauri-apps/api/event'
import { Icon } from './icons'
import type { RunState } from './Shell'
import { setChrome } from './chromeStore'
import { clampUser, capThought, thoughtHint, needsUserClamp } from './clamp'
import { projectName, relativeTime, sessionLabel } from './sessionMeta'
import { ensureIndex, getSnapshotRows, invalidate, useSessionStore } from './sessionStore'
import { ConfirmDialog } from './Dialog'
import { launch, magnetize, ripple } from './motion'
import { beginBusy, endBusy } from './busy'
import {
  lastSession,
  memoryKeyFor,
  readMemory,
  readOpenRunKeys,
  readOpenToolKeys,
  readSessionEvents,
  rememberLast,
  readSetting,
  writeDraft,
  writeSessionEvents,
  writeSetting,
  writeOpenRunKeys,
  writeOpenToolKeys,
  writeScroll,
} from './memory'
import { Markdown } from './Markdown'
import { EnvDashboard } from './EnvDashboard'
import { RotatingHero } from './RotatingHero'
import { celebrate } from './celebrate'
import { setSessionState } from './runStore'
import { SessionInspector } from './SessionInspector'
import { readSessionConfig } from './inspector'
import { setInspectorAvailable, setInspectorOpen, useInspector } from './inspectorStore'

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

type Block =
  | { kind: 'user'; id: string; text: string }
  | { kind: 'assistant'; id: string; text: string }
  | { kind: 'thought'; id: string; text: string }
  | {
      kind: 'tool'
      id: string
      name: string
      title: string
      status: 'pending' | 'in_progress' | 'completed' | 'failed'
      input?: string
      output?: string
      locations?: string[]
      /** our own clock: ACP carries no timings, and an estimate beats nothing */
      startedAt?: number
      endedAt?: number
    }
  | {
      kind: 'permission'
      id: string
      requestId: unknown
      title: string
      command?: string
      options: Array<{ optionId: string; name: string; kind: string }>
      answered?: string
    }
  | { kind: 'error'; id: string; text: string }
  | { kind: 'footer'; id: string; text: string }

type TailEvent = { kind: string; text: string; id?: string; name?: string; status?: string }

type Status = 'idle' | 'starting' | 'ready' | 'running' | 'exited'
type Usage = { used: number; size: number; cost: number; currency: string }
type PlanEntry = { content: string; status: string; priority?: string }
type ConfigOption = { id: string; name?: string; currentValue?: string; options?: Array<{ value: string; name?: string; description?: string }> }
type ConfigId = 'model' | 'mode' | 'thinking'
/** A pick made while looking at a session that is not attached to the engine yet. */
type PendingConfig = { path: string; values: Partial<Record<ConfigId, string>> }

/** ACP v1 calls the key `id`, v2 calls it `configId`; the rest of the window only sees `id`. */
function normalizeConfigOptions(raw: unknown): ConfigOption[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const id = typeof entry.id === 'string' ? entry.id : typeof entry.configId === 'string' ? entry.configId : ''
    if (!id) return []
    const offered = Array.isArray(entry.options)
      ? entry.options.flatMap((choice) => {
          if (!isRecord(choice) || typeof choice.value !== 'string') return []
          return [{
            value: choice.value,
            name: typeof choice.name === 'string' ? choice.name : undefined,
            description: typeof choice.description === 'string' ? choice.description : undefined,
          }]
        })
      : undefined
    return [{
      id,
      name: typeof entry.name === 'string' ? entry.name : undefined,
      currentValue: typeof entry.currentValue === 'string' ? entry.currentValue : undefined,
      options: offered,
    }]
  })
}

let counter = 0
const nextId = () => `b${++counter}`

/** The session the engine currently has open. Survives navigation; the host is a singleton. */
let attachedSession: string | null = null

/** A message typed before the session was attached; sent as soon as the engine takes it. */
let pendingPrompt: string | null = null

/** Bounds for replayed history: the newest blocks win, text per block is clamped. */
const MAX_BLOCKS = 600
/** Rendered per page. Everything stays in memory; only this many blocks reach the DOM. */
const PAGE_BLOCKS = 80
const MAX_TEXT = 24_000

function clampText(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n… truncated` : text
}

function bound(list: Block[]): Block[] {
  return list.length > MAX_BLOCKS ? list.slice(list.length - MAX_BLOCKS) : list
}

/** ACP carries content as `{content: [{text}]}`; read it by narrowing, not by asserting. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(textOf).join('')
  if (!isRecord(content)) return ''
  if (typeof content.text === 'string') return content.text
  const blocks = content.content
  if (Array.isArray(blocks)) return blocks.map(textOf).join('')
  if (isRecord(blocks)) return textOf(blocks)
  return ''
}

/** `[{optionId, name, kind}]` from an unknown array, dropping anything malformed. */
function optionList(value: unknown): Array<{ optionId: string; name: string; kind: string }> {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    if (!isRecord(entry)) return []
    const optionId = typeof entry.optionId === 'string' ? entry.optionId : null
    if (!optionId) return []
    return [
      {
        optionId,
        name: typeof entry.name === 'string' ? entry.name : optionId,
        kind: typeof entry.kind === 'string' ? entry.kind : 'allow_once',
      },
    ]
  })
}

const QUICK_ACTIONS = [
  { icon: 'branch', label: 'Review uncommitted diff', prompt: 'Review the uncommitted changes in this project and list the risks.' },
  { icon: 'alert', label: 'Fix last failure', prompt: 'Find the most recent failing build or test and fix it.' },
  { icon: 'file', label: 'Summarize session', prompt: 'Summarize what happened in the most recent session.' },
  { icon: 'pencil', label: 'Write a plan', prompt: 'Write an implementation plan for the next change in this project.' },
]

function Menu(props: {
  icon: string
  label: string
  hint?: string
  options: Array<{ value: string; name: string; note?: string }>
  value: string
  onPick: (value: string) => void
  disabled?: boolean
  compact?: boolean
  searchable?: boolean
  facets?: string[]
  wide?: boolean
  onOpen?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [closing, setClosing] = useState(false)
  const [active, setActive] = useState(-1)
  const [query, setQuery] = useState('')
  const [facet, setFacet] = useState('all')
  const ref = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) closeMenu()
    }
    document.addEventListener('mousedown', onDown)
    return () => {
      document.removeEventListener('mousedown', onDown)
      if (exitTimer.current) clearTimeout(exitTimer.current)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    setActive(props.options.findIndex((option) => option.value === props.value))
    setQuery('')
    setFacet('all')
    listRef.current?.focus()
  }, [open])

  const needle = query.trim().toLowerCase()
  const inFacet =
    facet === 'all' ? props.options : props.options.filter((option) => option.note === facet)
  const options = needle
    ? inFacet.filter(
        (option) =>
          option.name.toLowerCase().includes(needle) || option.value.toLowerCase().includes(needle),
      )
    : inFacet
  const move = (delta: number) => {
    setActive((index) => {
      // clamp against the FILTERED list: a typed query can shrink it below the full set
      const count = options.length
      if (count === 0) return -1
      const next = index < 0 ? (delta > 0 ? 0 : count - 1) : index + delta
      return Math.max(0, Math.min(count - 1, next))
    })
  }

  const exitTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const closeMenu = () => {
    if (!open || closing) return
    setClosing(true)
    exitTimer.current = setTimeout(() => {
      setOpen(false)
      setClosing(false)
    }, 110)
  }

  const choose = (value: string) => {
    props.onPick(value)
    closeMenu()
  }

  const current = props.options.find((option) => option.value === props.value)

  return (
    <div class="menu-wrap" ref={ref}>
      <button
        class={`approval${open ? ' open' : ''}${props.compact ? ' compact' : ''}`}
        data-value={props.value}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={props.value === 'yolo' ? 'YOLO: commands run without prompts' : props.label}
        disabled={props.disabled}
        onClick={() => {
          if (!open) props.onOpen?.()
          setOpen((value) => !value)
        }}
      >
        {!props.compact && <Icon name={props.icon} size={14} />}
        <span>{current?.name ?? props.label}</span>
        <svg class={`chev${open ? ' up' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
          <use href="#i-chevdown" />
        </svg>
      </button>
      {open && (
        <div
          class={`menu${closing ? ' closing' : ''}${props.wide ? ' wide' : ''}`}
          role="listbox"
          aria-label={props.label}
          tabindex={0}
          ref={listRef}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
            else if (event.key === 'Home') { event.preventDefault(); setActive(0) }
            else if (event.key === 'End') { event.preventDefault(); setActive(Math.max(0, options.length - 1)) }
            else if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              const option = options[active]
              if (option) choose(option.value)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              closeMenu()
            }
          }}
        >
          {props.facets && props.facets.length > 0 && (
            <div class="menu-facets" role="group" aria-label="Providers">
              <button
                type="button"
                class={facet === 'all' ? 'on' : ''}
                aria-pressed={facet === 'all'}
                onKeyDown={(event) => event.stopPropagation()}
                onClick={() => {
                  setFacet('all')
                  setActive(0)
                }}
              >
                All
              </button>
              {props.facets.map((provider) => (
                <button
                  type="button"
                  key={provider}
                  class={facet === provider ? 'on' : ''}
                  aria-pressed={facet === provider}
                  onKeyDown={(event) => event.stopPropagation()}
                  onClick={() => {
                    setFacet(provider)
                    setActive(0)
                  }}
                >
                  {provider}
                </button>
              ))}
            </div>
          )}
          {props.searchable && (
            <input
              class="menu-search"
              value={query}
              placeholder="Search models"
              aria-label="Search"
              onInput={(event) => {
                setQuery((event.currentTarget as HTMLInputElement).value)
                setActive(0)
              }}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
                else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
                else if (event.key === 'Enter') {
                  event.preventDefault()
                  const option = options[active >= 0 ? active : 0]
                  if (option) choose(option.value)
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  closeMenu()
                }
              }}
            />
          )}
          {options.length === 0 && (
            <div class="menu-hint">
              {props.facets ? 'No models for this provider' : 'reading the model list…'}
            </div>
          )}
          {options.map((option, index) => (
            <button
              key={option.value}
              role="option"
              aria-selected={option.value === props.value}
              class={`${option.value === props.value ? 'on' : ''}${index === active ? ' active' : ''}`}
              onClick={() => choose(option.value)}
            >
              <span>{option.name}</span>
              {option.note && <span class="note">{option.note}</span>}
            </button>
          ))}
          {props.hint && <div class="menu-hint">{props.hint}</div>}
        </div>
      )}
    </div>
  )
}

const EFFORT_SHORT: Record<string, string> = {
  minimal: 'min',
  medium: 'med',
}

function EffortMenu(props: {
  icon: string
  label: string
  value: string
  options: Array<{ value: string; name: string; description?: string }>
  disabled?: boolean
  onOpen?: () => void
  onPick: (value: string) => void
}) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const index = Math.max(0, props.options.findIndex((option) => option.value === props.value))
  const selected = props.options[index]
  const maxed =
    (selected?.value ?? '').toLowerCase() === 'max' ||
    (selected?.name ?? '').toLowerCase() === 'max'

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  return (
    <div class="menu-wrap" ref={ref}>
      <button
        class={`approval compact${open ? ' open' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={props.disabled}
        title={`${props.label}: ${props.options[index]?.name ?? props.value}`}
        onClick={() => {
          if (!open) props.onOpen?.()
          setOpen((value) => !value)
        }}
      >
        <span>{props.options[index]?.name ?? props.value}</span>
        <svg class={`chev${open ? ' up' : ''}`} viewBox="0 0 24 24" aria-hidden="true">
          <use href="#i-chevdown" />
        </svg>
      </button>
      {open && (
        <div class="menu effort" data-max={maxed ? 'true' : 'false'} role="dialog" aria-label={props.label}>
          <div class="effort-title" key={index}>
            {props.options[index]?.name ?? props.value}
          </div>
          {props.options[index]?.description && (
            <div class="effort-desc">{props.options[index]?.description}</div>
          )}
          <input
            type="range"
            min={0}
            max={props.options.length - 1}
            step={1}
            value={index}
            style={`--fill:${props.options.length > 1 ? (index / (props.options.length - 1)) * 100 : 0}%`}
            aria-label={props.label}
            aria-valuetext={props.options[index]?.name ?? props.value}
            onInput={(event) => {
              const next = props.options[Number((event.currentTarget as HTMLInputElement).value)]
              if (next) props.onPick(next.value)
            }}
          />
          <div class="effort-ticks">
            {props.options.map((option, tick) => (
              <button
                key={option.value}
                class={tick === index ? 'on' : ''}
                title={option.name}
                style={(() => {
                  const percent = props.options.length > 1 ? (tick / (props.options.length - 1)) * 100 : 0
                  return `left:calc(${percent}% + ${(12 - percent * 0.24).toFixed(2)}px)`
                })()}
                onClick={() => props.onPick(option.value)}
              >
                {EFFORT_SHORT[option.value] ?? option.name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

/** Engine errors arrive as JSON-RPC envelopes; show the sentence, keep the envelope behind details. */
function errorParts(raw: string): { message: string; detail: string } {
  try {
    const parsed = JSON.parse(raw)
    const candidate =
      parsed?.message ?? parsed?.error?.message ?? parsed?.data?.message ?? parsed?.data
    if (typeof candidate === 'string' && candidate.trim()) {
      const detail = JSON.stringify(parsed, null, 2)
      return { message: candidate.trim(), detail: detail === JSON.stringify(candidate) ? '' : detail }
    }
  } catch {
    /* not JSON — the text is already the message */
  }
  return { message: raw, detail: '' }
}

/** One verb per tool, so a row reads like a sentence instead of a protocol dump. */
const TOOL_VERB: Record<string, string> = {
  read: 'Read',
  grep: 'Searched',
  glob: 'Listed',
  bash: 'Ran',
  edit: 'Edited',
  write: 'Wrote',
  task: 'Delegated',
  eval: 'Evaluated',
}

/** Disk replay stores arguments as JSON; show the useful path/pattern, not the whole object. */
function summarizeTool(name: string, raw: string): string {
  const body = raw.trim().startsWith(name) ? raw.trim().slice(name.length).trim() : raw.trim()
  if (!body) return ''
  let value = body
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>
    value = String(
      parsed.path ??
        parsed.file_path ??
        parsed.pattern ??
        parsed.i ??
        parsed.intent ??
        parsed.query ??
        parsed.description ??
        parsed.command ??
        body,
    )
  } catch {
    /* arguments may be a plain string */
  }
  return value.replace(/\s+/g, ' ').trim().slice(0, 72)
}

const STATUS_TEXT: Record<string, string> = {
  pending: 'queued',
  in_progress: 'running',
  completed: 'done',
  failed: 'failed',
}

function currentTarget(): { session: string | null; project: string | null } {
  const hash = typeof location !== 'undefined' ? location.hash : ''
  const params = new URLSearchParams(hash.split('?')[1] ?? '')
  return { session: params.get('session'), project: params.get('project') }
}

/** Everything a block shows, flattened for the in-thread search. */
function blockText(block: Block): string {
  switch (block.kind) {
    case 'user':
    case 'assistant':
    case 'footer':
      return block.text
    case 'tool':
      return `${block.name} ${block.title}`
    case 'permission':
      return `${block.title} ${block.command ?? ''}`
    case 'error':
      return block.text
    default:
      return ''
  }
}

export function Workspace() {
  const [status, setStatus] = useState<Status>('idle')
  const [tool, setTool] = useState<string | undefined>(undefined)
  const [approval, setApproval] = useState<'always-ask' | 'yolo'>(
    () => (readSetting('approval') === 'yolo' ? 'yolo' : 'always-ask'),
  )
  const [cwd, setCwd] = useState('')
  const [blocks, setBlocks] = useState<Block[]>([])
  const memoryKey = memoryKeyFor(currentTarget())
  const [draft, setDraft] = useState(() => readMemory(memoryKey).draft)
  /** Slash commands the engine advertises for this session. */
  const [commands, setCommands] = useState<
    Array<{ name: string; description?: string; hint?: string }>
  >([])
  const [cmdIndex, setCmdIndex] = useState(0)
  /** Escape hides the suggestion list without clearing the typed slash token. */
  const [cmdHidden, setCmdHidden] = useState(false)
  const [usage, setUsage] = useState<Usage | null>(null)
  const cachedOptions = useMemo(() => {
    try {
      return normalizeConfigOptions(JSON.parse(readSetting('config') ?? '[]'))
    } catch {
      return []
    }
  }, [])
  const [model, setModel] = useState<string>(
    () => cachedOptions.find((entry) => entry.id === 'model')?.currentValue ?? readSetting('model') ?? '',
  )
  const [configOptions, setConfigOptions] = useState<ConfigOption[]>(cachedOptions)
  const [mode, setMode] = useState<string>(() => readSetting('mode') ?? '')
  const [thinking, setThinking] = useState<string>(() => readSetting('thinking') ?? '')
  const [recruiting, setRecruiting] = useState(false)
  const toolKey = (block: Extract<Block, { kind: 'tool' }>) => `${block.name}|${block.title}`

  const [openTools, setOpenTools] = useState<Record<string, boolean>>(() => {
    const remembered = readOpenToolKeys(memoryKey)
    return Object.fromEntries(remembered.map((key) => [key, true]))
  })
  const [previewRow, setPreviewRow] = useState<
    { id: string; cwd: string; label: string; size: number; path: string } | null
  >(null)
  const [windowSize, setWindowSize] = useState(PAGE_BLOCKS)
  const [plan, setPlan] = useState<PlanEntry[]>([])
  const [planOpen, setPlanOpen] = useState(true)
  const inspector = useInspector()
  const sideOpen = inspector.open
  const closeInspector = useCallback(() => setInspectorOpen(false), [])
  const [dismissedPermission, setDismissedPermission] = useState<string | null>(null)
  const pendingPermissionIdRef = useRef<string | null>(null)
  const [clock, setClock] = useState(() => Date.now())
  const [copied, setCopied] = useState<string | null>(null)
  /** user blocks clamped to USER_CLAMP until expanded; per-block, session-local */
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const sendRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const eventsRef = useRef<HTMLDivElement>(null)
  const stickRef = useRef(true)
  const [following, setFollowing] = useState(true)
  const [runSince, setRunSince] = useState<number | null>(null)
  const [stopping, setStopping] = useState(false)
  const [copiedError, setCopiedError] = useState<string | null>(null)
  const stoppingRef = useRef(false)
  const prevStatusRef = useRef<RunState>('idle')
  const celebrateArmedRef = useRef(false)
  const [celebrating, setCelebrating] = useState(false)
  const [unseen, setUnseen] = useState(0)
  const [inspectorRefresh, setInspectorRefresh] = useState(0)
  const [liveSessionId, setLiveSessionId] = useState<string | null>(null)
  const [openRuns, setOpenRuns] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(readOpenRunKeys(memoryKey).map((key) => [key, true])),
  )
  const seenLenRef = useRef<number | null>(null)
  const index = useSessionStore()


  /** `#/?session=<path>` or `#/?project=<key>` — both mean "continue this conversation". */
  const targetRef = useMemo(() => {
    const hash = typeof location !== 'undefined' ? location.hash : ''
    const params = new URLSearchParams(hash.split('?')[1] ?? '')
    return {
      session: params.get('session'),
      project: params.get('project'),
      cwd: params.get('cwd'),
    }
  }, [])

  const targetRow = useMemo(() => {
    if (index.rows.length === 0) return undefined
    if (targetRef.session) return index.rows.find((row) => row.path === targetRef.session)
    if (targetRef.project) return index.rows.find((row) => (row.cwd ?? row.dir) === targetRef.project)
    return undefined
  }, [index.rows, targetRef])

  // the caption switch only exists while a conversation is on screen
  useEffect(() => {
    setInspectorAvailable(Boolean(targetRow))
  }, [targetRow])
  useEffect(() => () => setInspectorAvailable(false), [])

  useEffect(() => {
    previewPathRef.current = targetRow?.path ?? null
    configTouchedRef.current = false
  }, [targetRow?.path])

  // default project: the folder the user picked stays put; otherwise the newest session's
  // cwd, so "continue where I left off" is one keystroke
  useEffect(() => {
    if (targetRef.cwd) {
      setCwd(targetRef.cwd)
      return
    }
    const saved = readSetting('cwd')
    if (saved && !targetRef.session && !targetRef.project) {
      setCwd(saved)
      return
    }
    // a cwd already chosen this mount (default or pick) is not re-litigated on rescan
    if (cwd) return
    const last = index.rows.find((row) => row.cwd)
    if (last?.cwd) {
      setCwd(last.cwd)
      return
    }
    // nothing indexed yet: fall back to the OMP data root, which exists on every machine
    void invoke<{ configRoot?: string }>('omp_paths')
      .then((paths) => {
        if (paths.configRoot) setCwd(paths.configRoot)
      })
      .catch(() => {})
  }, [index.rows, targetRef.cwd, cwd])

  const append = useCallback(
    (block: Block) => {
      // a direct append (tool row, footer, error) must not overtake buffered stream
      // text already waiting for its frame — drain it into the same flush window
      const waiting = Object.entries(streamBuffers.current).filter(([, v]) => v)
      for (const [kind, text] of waiting) {
        delete streamBuffers.current[kind as 'user' | 'assistant' | 'thought']
        const delta = text ?? ''
        if (!delta) continue
        setBlocks((list) => {
          const last = list[list.length - 1]
          if (last && last.kind === kind) {
            const next = [...list]
            next[next.length - 1] = { ...last, text: clampText((last as { text: string }).text + delta) } as Block
            return next
          }
          return bound([...list, { kind, id: nextId(), text: clampText(delta) } as Block])
        })
      }
      setBlocks((list) => bound([...list, block]))
    },
    [],
  )

  /** Appends a delta to the last block of the given kind, or starts one. */
  const appendTo = useCallback((kind: 'user' | 'assistant' | 'thought', text: string) => {
    if (!text) return
    // stream chunks arrive per token; coalescing them into one commit per frame turns
    // dozens of array copies + re-renders a second into one, with no visible latency
    const buffer = streamBuffers.current[kind]
    if (buffer === undefined) {
      streamBuffers.current[kind] = text
    } else {
      streamBuffers.current[kind] = buffer + text
      return
    }
    requestAnimationFrame(() => {
      const pending = streamBuffers.current[kind]
      delete streamBuffers.current[kind]
      if (!pending) return
      setBlocks((list) => {
        const last = list[list.length - 1]
        if (last && last.kind === kind) {
          const next = [...list]
          next[next.length - 1] = { ...last, text: clampText(last.text + pending) } as Block
          return next
        }
        return bound([...list, { kind, id: nextId(), text: clampText(pending) } as Block])
      })
    })
  }, [])

  const upsertTool = useCallback((callId: string, patch: Partial<Extract<Block, { kind: 'tool' }>>) => {
    setBlocks((list) => {
      const at = list.findIndex((block) => block.kind === 'tool' && block.id === callId)
      if (at === -1) {
        return bound([
          ...list,
          {
            kind: 'tool',
            id: callId,
            name: patch.name ?? 'tool',
            title: patch.title ?? callId,
            status: patch.status ?? 'pending',
            input: patch.input,
            output: patch.output,
            locations: patch.locations,
            startedAt: Date.now(),
            endedAt: patch.status === 'completed' || patch.status === 'failed' ? Date.now() : undefined,
          },
        ])
      }
      const previous = list[at] as Extract<Block, { kind: 'tool' }>
      const finished = patch.status === 'completed' || patch.status === 'failed'
      const next = [...list]
      next[at] = {
        ...previous,
        ...patch,
        startedAt: previous.startedAt ?? Date.now(),
        endedAt: previous.endedAt ?? (finished ? Date.now() : undefined),
      }
      return next
    })
  }, [])

  const promptIdRef = useRef<number | null>(null)
  const newSessionRef = useRef<string | null>(null)
  const busyRef = useRef(false)
  /** Streaming deltas waiting for the next frame, keyed by block kind. */
  const streamBuffers = useRef<Record<'user' | 'assistant' | 'thought', string | undefined>>({
    user: undefined,
    assistant: undefined,
    thought: undefined,
  })
  /** While true, ACP updates are the replay of history we already painted from disk. */
  const replayingRef = useRef(false)
  const resumedRef = useRef(false)
  /** A session preview fills the pills from disk; a user pick must win over that read. */
  const configTouchedRef = useRef(false)
  const previewPathRef = useRef<string | null>(null)
  const pendingConfigRef = useRef<PendingConfig>({ path: '', values: {} })

  useEffect(() => {
    if (!isTauri) return
    const disposers: Array<() => void> = []

    listen<unknown>('acp://update', (event) => {
      if (replayingRef.current) return
      const payload = isRecord(event.payload) ? event.payload : {}
      const params = isRecord(payload.params) ? payload.params : {}
      const update = isRecord(params.update) ? params.update : {}
      const type = String(update.sessionUpdate ?? '')
      if (type === 'user_message_chunk') {
        appendTo('user', textOf(update.content))
      } else if (type === 'agent_message_chunk') {
        appendTo('assistant', textOf(update.content))
      } else if (type === 'agent_thought_chunk') {
        appendTo('thought', textOf(update.content))
      } else if (type === 'tool_call') {
        upsertTool(String(update.toolCallId), {
          name: String(update.name ?? 'tool'),
          title: String(update.title ?? ''),
          status: (update.status as 'pending') ?? 'pending',
          input: update.rawInput ? JSON.stringify(update.rawInput, null, 2) : undefined,
          locations: Array.isArray(update.locations)
            ? (update.locations as Array<{ path?: string }>).map((l) => l.path ?? '').filter(Boolean)
            : undefined,
        })
      } else if (type === 'tool_call_update') {
        const text = textOf(update.rawOutput)
        upsertTool(String(update.toolCallId), {
          status: (update.status as 'completed') ?? 'in_progress',
          output: text || undefined,
        })
      } else if (type === 'plan') {
        const entries = Array.isArray(update.entries) ? update.entries : []
        setPlan(
          entries.flatMap((entry) => {
            if (!isRecord(entry) || typeof entry.content !== 'string') return []
            return [{
              content: entry.content,
              status: typeof entry.status === 'string' ? entry.status : 'pending',
              priority: typeof entry.priority === 'string' ? entry.priority : undefined,
            }]
          }),
        )
      } else if (type === 'available_commands_update') {
        const list = Array.isArray(update.availableCommands) ? update.availableCommands : []
        setCommands(
          list.flatMap((entry) => {
            if (!isRecord(entry) || typeof entry.name !== 'string') return []
            const input = isRecord(entry.input) ? entry.input : {}
            return [{
              name: entry.name,
              description: typeof entry.description === 'string' ? entry.description : undefined,
              hint: typeof input.hint === 'string' ? input.hint : undefined,
            }]
          }),
        )
      } else if (type === 'config_option_update') {
        const options = normalizeConfigOptions(update.configOptions)
        if (options.length > 0) {
          adoptOptions(options)
          const current = options.find((entry) => entry.id === 'model')?.currentValue
          if (current) writeSetting('model', current)
        }
      } else if (type === 'current_mode_update') {
        const next = typeof update.currentModeId === 'string' ? update.currentModeId : ''
        if (next) setMode(next)
      } else if (type === 'usage_update') {
        const cost = isRecord(update.cost) ? update.cost : {}
        setUsage({
          used: Number(update.used ?? 0),
          size: Number(update.size ?? 0),
          cost: Number(cost.amount ?? 0),
          currency: typeof cost.currency === 'string' ? cost.currency : 'USD',
        })
      }
    }).then((fn) => disposers.push(fn))

    listen<{ id: number; result?: { stopReason?: string; usage?: Record<string, number> }; error?: unknown }>(
      'acp://result',
      (event) => {
        const { id, result, error } = event.payload
        if (promptIdRef.current !== null && id === promptIdRef.current) {
          const stop = result?.stopReason ?? 'end_turn'
          const tokens = result?.usage
          // a cancelled run is a state change, not a completion moment
          celebrateArmedRef.current = stop === 'end_turn' || stop === 'max_tokens'
          const label =
            stop === 'cancelled'
              ? 'Stopped'
              : stop === 'end_turn'
                ? 'Done'
                : stop === 'max_tokens'
                  ? 'Context limit reached'
                  : stop
          append({
            kind: 'footer',
            id: nextId(),
            text: tokens ? `${label} · ${tokens.inputTokens ?? 0} in / ${tokens.outputTokens ?? 0} out` : label,
          })
          setStatus('ready')
          promptIdRef.current = null
        } else if (error) {
          append({ kind: 'error', id: nextId(), text: JSON.stringify(error) })
        }
      },
    ).then((fn) => disposers.push(fn))

    listen<{ id?: unknown; params?: Record<string, unknown> }>('acp://permission', (event) => {
      const params = event.payload.params ?? {}
      const toolCall = isRecord(params.toolCall) ? params.toolCall : {}
      const raw = isRecord(toolCall.rawInput) ? toolCall.rawInput : undefined
      append({
        kind: 'permission',
        id: nextId(),
        requestId: event.payload.id ?? params.requestId,
        title: String(toolCall.title ?? 'Approval needed'),
        command: raw?.command ? String(raw.command) : undefined,
        options: optionList(params.options),
      })
      setStatus('running')
    }).then((fn) => disposers.push(fn))

    listen<{ state: string }>('acp://status', (event) => {
      if (event.payload.state === 'exited') {
        attachedSession = null
        setStatus('exited')
        append({ kind: 'error', id: nextId(), text: 'engine exited — start a new turn to respawn it' })
      }
    }).then((fn) => disposers.push(fn))

    return () => disposers.forEach((fn) => fn())
  }, [append, appendTo, upsertTool])

  /** Mirror what the engine says the session is using, not a global preference. A brand-new
   *  session may instead start from the stored choice after `applyStored` has sent it. */
  const adoptOptions = useCallback((raw: unknown, preferStored = false) => {
    if (!Array.isArray(raw)) return
    const options = normalizeConfigOptions(raw)
    setConfigOptions(options)
    writeSetting('config', JSON.stringify(options))
    const pick = (id: string) => {
      const option = options.find((entry) => entry.id === id)
      if (preferStored) {
        const wanted = readSetting(id)
        const offered = option?.options?.map((choice) => choice.value) ?? []
        if (wanted && (offered.length === 0 || offered.includes(wanted))) return wanted
      }
      return option?.currentValue ?? ''
    }
    setModel(pick('model'))
    setMode(pick('mode'))
    setThinking(pick('thinking'))
  }, [])

  /** Hands the session to the engine. The agent replays it, so the timeline refills itself. */
  const attach = useCallback(
    async (row: { sessionId: string; cwd: string | null; path: string }, fromDisk = false) => {
      const projectCwd = row.cwd ?? cwd
      beginBusy('engine')
      try {
        setStatus('starting')
        await invoke('acp_start', { approval })
        if (!fromDisk) setBlocks([])
        replayingRef.current = fromDisk
        const loaded = await invoke<{ configOptions?: unknown }>('acp_load', {
          sessionId: row.sessionId,
          cwd: projectCwd,
        })
        // resume/replay already carries the session's model, mode, and thinking level;
        // applying global defaults here would overwrite the conversation we just opened
        adoptOptions(loaded.configOptions)
        const pending = pendingConfigRef.current
        if (pending.path === row.path) {
          pendingConfigRef.current = { path: '', values: {} }
          for (const [id, value] of Object.entries(pending.values) as Array<[ConfigId, string]>) {
            try {
              await invoke('acp_set_config', { configId: id, value })
            } catch (e) {
              append({ kind: 'error', id: nextId(), text: String(e) })
            }
          }
          if (pending.values.model) setModel(pending.values.model)
          if (pending.values.mode) setMode(pending.values.mode)
          if (pending.values.thinking) setThinking(pending.values.thinking)
        }
        attachedSession = row.path
        setStatus('ready')

        // OMP may roll a large session into a new file: follow whatever it actually opened
        await adoptEngineSession(row.sessionId)

        if (pendingPrompt) {
          const text = pendingPrompt
          pendingPrompt = null
          setDraft('')
          append({ kind: 'user', id: nextId(), text })
          setStatus('running')
          const id = await invoke<number>('acp_prompt', { text })
          promptIdRef.current = id
          setTimeout(() => void adoptEngineSession(row.sessionId), 1200)
        }
      } catch (e) {
        append({ kind: 'error', id: nextId(), text: String(e) })
        setStatus('idle')
      } finally {
        endBusy('engine')
      }
    },
    [append, approval, adoptOptions, cwd],
  )

  /** OMP may move the conversation to a new file; follow it so the window never shows a dead one. */
  const adoptEngineSession = useCallback(async (requestedId: string) => {
    try {
      const actual = await invoke<string | null>('acp_session_id')
      if (!actual || actual === requestedId) return
      invalidate()
      await ensureIndex(true)
      const row = getSnapshotRows().find((candidate) => candidate.sessionId === actual)
      if (!row) return
      attachedSession = row.path
      if (location.hash !== `#/?session=${encodeURIComponent(row.path)}`) {
        location.hash = `#/?session=${encodeURIComponent(row.path)}`
      }
    } catch {
      /* the engine may already be gone */
    }
  }, [])

  /** Continue: the engine takes the session. Large ones ask first, because that is where OMP copies. */
  const continueSession = useCallback(async () => {
    if (!targetRow) return
    await attach(targetRow, blocks.length > 0)
  }, [attach, blocks.length, targetRow])

  // Resuming: the agent replays the session as updates, so the timeline fills itself.
  useEffect(() => {
    if (resumedRef.current || !targetRow) return
    resumedRef.current = true
    if (!isTauri) {
      setCwd(targetRow.cwd ?? '/demo/mochi')
      setBlocks([
        { kind: 'user', id: 'demo-u1', text: sessionLabel(targetRow) },
        {
          kind: 'thought',
          id: 'demo-th1',
          text: [
            'The inspector should carry **real** session facts, not decoration. Context window comes from live ACP usage; when that is missing the JSONL totals plus an inferred window are the fallback.',
            '',
            '- cache hit is a share of prompt tokens',
            '- cost accumulates across turns',
            '',
            '```ts',
            'const ctxPct = Math.round((ctxUsed / ctxWindow) * 100)',
            '```',
          ].join('\n'),
        },
        {
          kind: 'tool',
          id: 'demo-t1',
          name: 'read',
          title: 'src/app/Workspace.tsx',
          status: 'completed',
          locations: [`${targetRow.cwd ?? '/demo/mochi'}/src/app/Workspace.tsx`],
        },
        {
          kind: 'assistant',
          id: 'demo-a1',
          text: 'Session preview in browser demo mode. Open the inspector on the right to check Context Window, Folder, Cache hit, Costs, Git diff, and File Viewer.',
        },
      ])
      setStatus('ready')
      return
    }
    const projectCwd = targetRow.cwd ?? cwd
    setCwd(projectCwd)
    configTouchedRef.current = false
    previewPathRef.current = targetRow.path
    rememberLast(
      `#/?session=${encodeURIComponent(targetRow.path)}`,
      sessionLabel(targetRow),
    )
    // the engine knows these only after attach; the session file already records them, so
    // the model and reasoning pills match the conversation the moment it appears
    void readSessionConfig(targetRow.path)
      .then((config) => {
        if (!config || configTouchedRef.current || previewPathRef.current !== targetRow.path) return
        if (config.model) setModel(config.model)
        setThinking(config.thinking ?? '')
      })
      .catch(() => {
        /* the file can disappear between the index scan and this read */
      })

    // paint from disk first (~20 ms), then attach the engine in the background: sending is
    // instant and the model list is known before the first message
    // read-only by default: no engine, no writes, no copies
    const cached = readSessionEvents(targetRow.path)
    if (cached && cached.length > 0) {
      tailRef.current = cached
      setBlocks(toTimeline(cached, 'c'))
      setStatus('ready')
    }
    void previewTranscript(targetRow)
  }, [targetRow])

  /** One SessionEvent → one Block. Tool results are merged into their call by `toTimeline`. */
  const eventToBlock = useCallback((event: TailEvent, id: string): Block => {
    if (event.kind === 'user') return { kind: 'user', id, text: clampText(event.text) }
    if (event.kind === 'thought') return { kind: 'thought', id, text: clampText(event.text) }
    if (event.kind === 'tool_result') {
      return {
        kind: 'tool',
        id: event.id ?? id,
        name: (event.name ?? 'tool').toLowerCase(),
        title: '',
        status: event.status === 'failed' ? 'failed' : 'completed',
        output: clampText(event.text),
      }
    }
    if (event.kind === 'tool') {
      const rawText = event.text.trim()
      const rawName = event.name ?? rawText.split(/\s+/)[0] ?? 'tool'
      const name = rawName.toLowerCase()
      const args = rawText.startsWith(rawName) ? rawText.slice(rawName.length).trim() : ''
      return {
        kind: 'tool',
        id: event.id ?? id,
        name,
        title: summarizeTool(name, args),
        status: event.status === 'failed' ? 'failed' : 'completed',
        input: args ? clampText(args) : undefined,
      }
    }
    return { kind: 'assistant', id, text: clampText(event.text) }
  }, [])

  /** Fold a disk/live batch: a result updates the tool call with the same id instead of
   *  becoming a second row. Old caches have no ids, so each such event still stands alone. */
  const toTimeline = useCallback((events: TailEvent[], prefix: string): Block[] => {
    const out: Block[] = []
    events.forEach((event, index) => {
      if (event.kind === 'state' || event.kind === 'config') return
      const block = eventToBlock(event, `${prefix}${index}`)
      if (event.kind === 'tool_result' && event.id && block.kind === 'tool') {
        const at = out.findIndex((candidate) => candidate.kind === 'tool' && candidate.id === block.id)
        if (at >= 0) {
          out[at] = { ...(out[at] as Extract<Block, { kind: 'tool' }>), output: block.output, status: block.status }
          return
        }
      }
      out.push(block)
    })
    return out
  }, [eventToBlock])

  /** One SessionEvent → one Block, merged with the previous block when the kind matches. */
  const mergeEvent = useCallback((list: Block[], event: TailEvent): Block[] => {
    if (!event.text) return list
    if (event.kind === 'config') return list
    if (event.kind === 'state') {
      // mochi-bridge entries: the CLI's turn state, shown in the pill rather than the timeline
      if (event.text.startsWith('tool ')) {
        setTool(event.text.slice(5))
        setStatus('running')
      } else if (event.text.endsWith(' started')) {
        setTool(undefined)
        setStatus('running')
      } else if (event.text.endsWith(' finished')) {
        setTool(undefined)
        setStatus('ready')
      }
      return list
    }
    if (event.kind === 'tool_result' && event.id) {
      const at = list.findIndex((block) => block.kind === 'tool' && block.id === event.id)
      if (at >= 0) {
        const next = [...list]
        next[at] = {
          ...(next[at] as Extract<Block, { kind: 'tool' }>),
          output: clampText(event.text),
          status: event.status === 'failed' ? 'failed' : 'completed',
        }
        return next
      }
    }

    const kind =
      event.kind === 'tool' || event.kind === 'tool_result' ? 'tool'
      : event.kind === 'thought' ? 'thought'
      : event.kind === 'user' ? 'user'
      : 'assistant'

    if (kind === 'tool') {
      if (event.id && list.some((block) => block.kind === 'tool' && block.id === event.id)) {
        return list
      }
      return bound([...list, eventToBlock(event, nextId())])
    }

    const last = list[list.length - 1]
    if (last && last.kind === kind) {
      const next = [...list]
      const tail = next[next.length - 1] as Extract<Block, { text: string }>
      next[next.length - 1] = { ...tail, text: clampText(tail.text + event.text) } as Block
      return next
    }
    return bound([...list, { kind, id: nextId(), text: clampText(event.text) } as Block])
  }, [eventToBlock])

  // CLI ⇄ Mochi live sync. The Rust follower tails the same session file and pushes only
  // appended lines, so a CLI turn appears without waiting for the 700 ms fallback poll.
  useEffect(() => {
    if (!isTauri) return
    const path = targetRow?.path ?? null
    if (!path) return
    let live = true
    let unlisten: (() => void) | undefined
    void listen<{
      path: string
      events: TailEvent[]
      reset: boolean
    }>('session://append', (event) => {
      if (!live || event.payload.path !== path) return
      // when Mochi owns the engine, ACP already streams these events
      if (attachedSession === path) return
      const incoming = event.payload.events ?? []
      const transcript = incoming.filter((entry) => entry.kind !== 'config')
      for (const entry of incoming) {
        if (entry.kind !== 'config' || !entry.text) continue
        if (entry.name === 'model') {
          setModel(entry.text)
          writeSetting('model', entry.text)
        } else if (entry.name === 'thinking') {
          setThinking(entry.text)
          writeSetting('thinking', entry.text)
        }
      }
      if (event.payload.reset) {
        tailRef.current = incoming.slice(-60)
        setBlocks(toTimeline(incoming, `f${Date.now()}-`))
        return
      }
      if (incoming.length === 0) return
      tailRef.current = [...tailRef.current, ...incoming].slice(-60)
      setBlocks((list) => transcript.reduce(mergeEvent, list))
    }).then((fn) => {
      if (!live) {
        fn()
        return
      }
      unlisten = fn
      void invoke('session_follow', { path }).catch(() => {})
    })
    return () => {
      live = false
      unlisten?.()
      void invoke('session_follow', { path: null }).catch(() => {})
    }
  }, [targetRow?.path, toTimeline, mergeEvent])

  const previewTranscript = useCallback(async (row: { path: string; sessionId: string; cwd: string | null; title: string | null }) => {
    beginBusy('session')
    try {
      const events = await invoke<TailEvent[]>('session_tail', { path: row.path, limit: 300 })
      setBlocks(toTimeline(events, 'p'))
      tailRef.current = events.slice(-60)
      writeSessionEvents(row.path, events)
      if (status === 'idle' || status === 'starting') setStatus('ready')
      setPreviewRow({
        id: row.sessionId,
        cwd: row.cwd ?? cwd,
        label: row.title?.trim() || 'session',
        size: (row as { size?: number }).size ?? 0,
        path: row.path,
      })
      return events.length
    } catch (e) {
      // still show the row: the transcript may be unreadable, but Continue must stay reachable
      setPreviewRow({
        id: row.sessionId,
        cwd: row.cwd ?? cwd,
        label: row.title?.trim() || 'session',
        size: (row as { size?: number }).size ?? 0,
        path: row.path,
      })
      append({ kind: 'error', id: nextId(), text: String(e) })
      return 0
    } finally {
      endBusy('session')
    }
  }, [append])

  /**
   * Live tail of the open session, polled. The CLI writes the same file, so this is what makes
   * the two windows show one conversation. A poll is stateless: it cannot miss an event, and a
   * rewritten file is detected by the overlap dropping to zero.
   */
  const tailRef = useRef<TailEvent[]>([])


  useEffect(() => {
    if (!isTauri || !targetRow) return
    // our own engine attached to this file? acp updates already paint every event, and
    // merging the file tail too would double them (the anchor cannot know what the
    // engine already drew). A dead engine drops the attachment case.
    if (attachedSession === targetRow.path && status !== 'exited') return
    let live = true
    const path = targetRow.path

    const tick = async () => {
      if (busyRef.current) return
      try {
        const events = await invoke<TailEvent[]>('session_tail', {
          path,
          limit: 60,
        })
        if (!live || busyRef.current) return
        const previous = tailRef.current
        if (events.length === 0) return

        // how much of the new tail is already on screen?
        let overlap = 0
        const max = Math.min(previous.length, events.length)
        for (let k = max; k > 0; k -= 1) {
          const head = events.slice(0, k)
          const tail = previous.slice(previous.length - k)
          if (head.every((event, i) => event.kind === tail[i].kind && event.text === tail[i].text)) {
            overlap = k
            break
          }
        }

        if (previous.length > 0 && overlap === 0) {
          // the file was rewritten (or replaced): rebuild rather than duplicate
          setBlocks([])
        }
        const fresh = events.slice(overlap)
        if (fresh.length > 0) {
          setBlocks((list) => fresh.reduce(mergeEvent, list))
        }
        tailRef.current = events
      } catch {
        /* the file may be mid-write; the next tick retries */
      }
    }

    void tick()
    // fast enough to feel live, cheap because the Rust side caches the parsed tail
    const timer = window.setInterval(() => void tick(), 2000)
    return () => {
      live = false
      window.clearInterval(timer)
    }
  }, [targetRow?.path, mergeEvent, status])

  const sendText = useCallback(async (raw: string) => {
    const text = raw.trim()
    if (!text || !isTauri) return
    try {
      if (targetRow && (attachedSession !== targetRow.path || status === 'exited')) {
        // a crashed engine is respawned inside attach, and the conversation reloads
        await attach(targetRow, blocks.length > 0)
      } else if (targetRow && attachedSession === targetRow.path && status !== 'exited') {
        // the engine still owns this session after a tab switch: no load, no copy
      } else if (newSessionRef.current !== null && status !== 'running') {
        // reuse the session created when the catalogue was opened; if the engine died
        // since, acp_start reaps it and the replacement needs its own session
        setStatus('starting')
        const info = await invoke<{ sessionId?: string | null }>('acp_start', { approval })
        if (!info.sessionId) {
          const session = await invoke<{ configOptions?: unknown }>('acp_new', { cwd })
          const options = normalizeConfigOptions(session.configOptions)
          await applyStored(options)
          adoptOptions(options, true)
          attachedSession = 'new'
        }
      } else if (status === 'idle' || status === 'exited') {
        setStatus('starting')
        await invoke('acp_start', { approval })
        const session = await invoke<{ configOptions?: unknown }>('acp_new', { cwd })
        newSessionRef.current = 'open'
        attachedSession = 'new'
        const options = normalizeConfigOptions(session.configOptions)
        await applyStored(options)
        adoptOptions(options, true)
      }
      replayingRef.current = false
      append({ kind: 'user', id: nextId(), text })
      celebrateArmedRef.current = true
      setPreviewRow(null)
      setStatus('running')
      const id = await invoke<number>('acp_prompt', { text })
      promptIdRef.current = id
      if (targetRow) {
        setTimeout(() => void adoptEngineSession(targetRow.sessionId), 1200)
      } else {
        void invoke<string | null>('acp_session_id')
          .then((sid) => {
            if (sid) setLiveSessionId(sid)
          })
          .catch(() => {})
      }
    } catch (e) {
      celebrateArmedRef.current = false
      append({ kind: 'error', id: nextId(), text: String(e) })
      setStatus('idle')
    }
  }, [append, approval, attach, cwd, status, targetRow])

  /** Leading `/token` in the draft opens the command list; a space ends it. */
  const slash = /^\/(\S*)$/.exec(draft)
  const cmdOpen = !!slash && !cmdHidden
  const cmdQuery = slash ? slash[1].toLowerCase() : ''
  const cmdList = cmdOpen
    ? commands.filter((command) => command.name.toLowerCase().startsWith(cmdQuery)).slice(0, 8)
    : []
  const completeCommand = (name: string) => {
    setDraft(`/${name} `)
    setCmdIndex(0)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const send = useCallback(async () => {
    setDraft('')
    await sendText(draft)
  }, [draft, sendText])

  const stop = useCallback(async () => {
    if (stoppingRef.current) return
    stoppingRef.current = true
    setStopping(true)
    // the engine usually answers in a frame or two; this only stops a stuck pill
    const failsafe = window.setTimeout(() => {
      stoppingRef.current = false
      setStopping(false)
    }, 5000)
    try {
      await invoke('acp_cancel')
    } catch {
      /* the turn may already be over */
    } finally {
      window.clearTimeout(failsafe)
    }
  }, [])

  const answer = useCallback(
    async (block: Extract<Block, { kind: 'permission' }>, optionId: string) => {
      try {
        await invoke('acp_permission_reply', { requestId: block.requestId, optionId })
        setBlocks((list) =>
          list.map((b) => (b.kind === 'permission' && b.id === block.id ? { ...b, answered: optionId } : b)),
        )
        // more approvals queued? walk the reader to the next one instead of leaving them to hunt
        requestAnimationFrame(() => {
          const scope = eventsRef.current
          if (!scope) return
          const cards = Array.from(scope.querySelectorAll<HTMLElement>('.approve:not(.done)'))
          if (cards.length === 0) return
          const target = cards[0]
          const rect = target.getBoundingClientRect()
          const visible = rect.top >= 0 && rect.bottom <= scope.clientHeight
          if (visible) {
            const input = inputRef.current
            input?.focus()
            return
          }
          target.scrollIntoView({ behavior: 'smooth', block: 'center' })
          target.classList.add('approve-flash')
          window.setTimeout(() => target.classList.remove('approve-flash'), 1200)
        })
      } catch (e) {
        append({ kind: 'error', id: nextId(), text: String(e) })
      }
    },
    [append],
  )

  // draft survives navigation
  useEffect(() => {
    writeDraft(memoryKey, draft)
  }, [draft, memoryKey])

  // switching targets swaps the composer's text: each session keeps its own draft
  useEffect(() => {
    setDraft(readMemory(memoryKey).draft ?? '')
  }, [memoryKey])

  useEffect(() => {
    busyRef.current = status === 'running' || status === 'starting'
  }, [status])

  // scroll position survives navigation; a fresh session starts pinned to the newest event
  useEffect(() => {
    const el = eventsRef.current
    if (!el) return
    const saved = readMemory(memoryKey).scrollTop
    stickRef.current = saved === 0
    setFollowing(saved === 0)
    if (saved > 0) requestAnimationFrame(() => { el.scrollTop = saved })
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120
      stickRef.current = near
      setFollowing(near)
      if (near) setUnseen(0)
      writeScroll(memoryKey, el.scrollTop)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [memoryKey])

  // events that arrived while the reader was somewhere else; cleared the moment they follow again
  useEffect(() => {
    const previous = seenLenRef.current
    seenLenRef.current = blocks.length
    if (previous === null) return // the first paint is the session, not a backlog
    const grew = blocks.length - previous
    if (grew <= 0) return
    if (following) setUnseen(0)
    else setUnseen((count) => count + grew)
  }, [blocks.length, following])

  // follow the stream: the container scrolls, not the page, and only when already at the end
  useEffect(() => {
    const element = eventsRef.current
    if (!element || !stickRef.current) return
    requestAnimationFrame(() => {
      element.scrollTop = element.scrollHeight
    })
  }, [blocks.length, status])

  // opening a session focuses the composer, so continuing is one keystroke
  useEffect(() => {
    if (inputRef.current) grow(inputRef.current)
  }, [draft])

  // the palette hands a slash-selected skill back to whichever composer is mounted
  useEffect(() => {
    const onInsert = (event: Event) => {
      const text = (event as CustomEvent<{ text?: string }>).detail?.text
      if (!text) return
      const element = inputRef.current
      const start = element?.selectionStart ?? 0
      const end = element?.selectionEnd ?? start
      setDraft((previous) => previous.slice(0, start) + text + previous.slice(end))
      requestAnimationFrame(() => {
        if (!element) return
        element.focus()
        const caret = start + text.length
        element.setSelectionRange(caret, caret)
        grow(element)
      })
    }
    window.addEventListener('mochi:insert', onInsert)
    return () => window.removeEventListener('mochi:insert', onInsert)
  }, [])

  // the launch screen is a composer first: land with the caret in it, cold start and
  // "New session" alike (a remount is a fresh mount)
  useEffect(() => {
    const query = new URLSearchParams(location.hash.split('?')[1] ?? '')
    if (query.get('session') || query.get('project') || query.get('cwd')) return
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    return () => cancelAnimationFrame(frame)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (status !== 'ready' || !resumedRef.current) return
    document.querySelector<HTMLTextAreaElement>('.dock .cmp-input')?.focus()
  }, [status])

  /** Choices made before a session existed are applied as soon as the agent reports its options. */
  const applyStored = useCallback(async (options: ConfigOption[]) => {
    for (const id of ['model', 'mode', 'thinking'] as const) {
      const wanted = readSetting(id)
      if (!wanted) continue
      const option = options.find((entry) => entry.id === id)
      if (!option || option.currentValue === wanted) continue
      try {
        await invoke('acp_set_config', { configId: id, value: wanted })
      } catch {
        /* the engine may not accept this yet; the next attach retries */
      }
    }
  }, [])

  /** The agent only reports its catalogue with a session. Open one when the user asks for the
   *  model list on the start page, and let the first message use that same session. */
  const ensureCatalog = useCallback(async () => {
    if (!isTauri || configOptions.length > 0 || newSessionRef.current) return
    setRecruiting(true)
    try {
      await invoke('acp_start', { approval })
      const session = await invoke<{ configOptions?: unknown }>('acp_new', { cwd })
      newSessionRef.current = 'open'
      attachedSession = 'new'
      const options = normalizeConfigOptions(session.configOptions)
      await applyStored(options)
      adoptOptions(options, true)
    } catch (e) {
      append({ kind: 'error', id: nextId(), text: String(e) })
    } finally {
      setRecruiting(false)
    }
  }, [adoptOptions, approval, append, applyStored, configOptions.length, cwd])

  const optionsOf = useCallback(
    (id: string) =>
      (configOptions.find((entry) => entry.id === id)?.options ?? []).map((choice) => ({
        value: choice.value,
        name: choice.name ?? choice.value,
        description: choice.description,
      })),
    [configOptions],
  )

  const modeOptions = useMemo(() => optionsOf('mode'), [optionsOf])
  const thinkingOptions = useMemo(() => optionsOf('thinking'), [optionsOf])
  const thinkingValue =
    thinking || configOptions.find((entry) => entry.id === 'thinking')?.currentValue || ''

  /** Any config option follows the same path: remember locally, tell the agent. */
  const pickConfig = useCallback(
    async (id: ConfigId, value: string) => {
      configTouchedRef.current = true
      if (id === 'model') setModel(value)
      if (id === 'mode') setMode(value)
      if (id === 'thinking') setThinking(value)
      writeSetting(id, value)
      if (!isTauri) return
      const attachedToView =
        status !== 'exited' &&
        (targetRow ? attachedSession === targetRow.path : attachedSession === 'new')
      if (!attachedToView) {
        // a preview is read-only; the pick is applied right after the session is attached,
        // so it cannot be silently undone by the session's stored config
        const path = targetRow?.path ?? ''
        const current = pendingConfigRef.current
        pendingConfigRef.current = {
          path,
          values: { ...(current.path === path ? current.values : {}), [id]: value },
        }
        return
      }
      try {
        await invoke('acp_set_config', { configId: id, value })
      } catch (e) {
        append({ kind: 'error', id: nextId(), text: String(e) })
      }
    },
    [append, status, targetRow],
  )

  const modelOptions = useMemo(() => {
    const option = configOptions.find((entry) => entry.id === 'model')
    return (option?.options ?? []).map((choice) => ({
      value: choice.value,
      name: choice.name ?? choice.value,
      note: choice.value.includes('/') ? choice.value.split('/')[0] : undefined,
    }))
  }, [configOptions])

  const modelProviders = useMemo(
    () => [...new Set(modelOptions.map((option) => option.note).filter(Boolean))].sort() as string[],
    [modelOptions],
  )

  /** The model is one more config option, so it shares the attach-aware path. */
  const pickModel = useCallback(
    (value: string) => pickConfig('model', value),
    [pickConfig],
  )

  /** One line of execution facts for the strip: how many calls, how many failed, how long. */
  const lastUserText = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i]
      if (block.kind === 'user') return block.text
    }
    return null
  }, [blocks])

  /** Retry only earns its place after a turn that did not finish cleanly. */
  const lastTurnFailed = useMemo(() => {
    for (let i = blocks.length - 1; i >= 0; i -= 1) {
      const block = blocks[i]
      if (block.kind === 'error') return true
      if (block.kind === 'footer') return !block.text.startsWith('Done')
      if (block.kind === 'permission') continue
      if (block.kind === 'user' || block.kind === 'assistant' || block.kind === 'tool') return false
    }
    return false
  }, [blocks])

  // the running pill stops the run, same verb as the composer's stop button
  useEffect(() => {
    const halt = () => {
      if (busyRef.current) void stop()
    }
    window.addEventListener('mochi:stop', halt)
    return () => window.removeEventListener('mochi:stop', halt)
  }, [stop])

  // a dismissed approval can be brought back from the title bar
  useEffect(() => {
    const reopen = () => {
      if (pendingPermissionIdRef.current) setDismissedPermission(null)
    }
    window.addEventListener('mochi:approval', reopen)
    return () => window.removeEventListener('mochi:approval', reopen)
  }, [])

  // the title bar's Failed pill asks for a retry; the prompt lives here
  useEffect(() => {
    const retry = () => {
      if (lastUserText && !busyRef.current) void sendText(lastUserText)
    }
    window.addEventListener('mochi:retry', retry)
    return () => window.removeEventListener('mochi:retry', retry)
  }, [lastUserText, sendText])

  const toolStats = useMemo(() => {
    const tools = blocks.filter((block): block is Extract<Block, { kind: 'tool' }> => block.kind === 'tool')
    if (tools.length === 0) return null
    const failed = tools.filter((tool) => tool.status === 'failed').length
    const running = tools.filter((tool) => tool.startedAt !== undefined && tool.endedAt === undefined).length
    const elapsed = tools.reduce(
      (sum, tool) =>
        sum + (tool.startedAt !== undefined ? Math.max(0, (tool.endedAt ?? clock) - tool.startedAt) : 0),
      0,
    )
    return { count: tools.length, failed, running, elapsed }
  }, [blocks, clock])

  /** Distinct files the tools mentioned, with a failure flag once any tool touching one failed. */
  const touchedFiles = useMemo(() => {
    const seen = new Map<string, { path: string; ok: boolean; count: number }>()
    for (const block of blocks) {
      if (block.kind !== 'tool' || !block.locations) continue
      for (const path of block.locations) {
        const entry = seen.get(path) ?? { path, ok: true, count: 0 }
        entry.count += 1
        if (block.status === 'failed') entry.ok = false
        seen.set(path, entry)
      }
    }
    return [...seen.values()].sort((a, b) => b.count - a.count).slice(0, 40)
  }, [blocks])

  const settled = blocks.every((block) => block.kind !== 'tool' || block.endedAt || block.startedAt === undefined)
  useEffect(() => {
    if (settled) return
    const id = window.setInterval(() => setClock(Date.now()), 500)
    return () => window.clearInterval(id)
  }, [settled])

  const hidden = Math.max(0, blocks.length - windowSize)
  const shown = hidden > 0 ? blocks.slice(hidden) : blocks

  // in-thread search: Ctrl F narrows the timeline to matching blocks; Esc or × clears
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const findInputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
        requestAnimationFrame(() => findInputRef.current?.focus())
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const findMatches = useMemo(() => {
    if (!findQuery.trim()) return null
    const needle = findQuery.toLowerCase()
    return shown.filter((block) => blockText(block).toLowerCase().includes(needle)).length
  }, [shown, findQuery])
  const findIndexRef = useRef(0)
  // a new query restarts the walk from the top; the cursor is only meaningful within one query
  const findIndexRefQuery = useRef('')
  if (findIndexRefQuery.current !== findQuery) {
    findIndexRefQuery.current = findQuery
    findIndexRef.current = 0
  }
  // Enter walks the matches in order; Shift+Enter walks backwards
  const jumpToMatch = (step: 1 | -1) => {
    const scope = eventsRef.current
    if (!scope || findMatches === 0) return
    const hits = Array.from(scope.querySelectorAll<HTMLElement>('.events-inner .ev:not(.ev-dim)'))
    if (hits.length === 0) return
    findIndexRef.current = (findIndexRef.current + step + hits.length) % hits.length
    const target = hits[findIndexRef.current]
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    target.classList.add('find-hit')
    window.setTimeout(() => target.classList.remove('find-hit'), 900)
  }

  // three or more identical tool calls in a row read as one action, not as three rows
  const toolRuns = useMemo(() => {
    const byIndex = new Map<number, { id: string; name: string; length: number; start: number }>()
    let index = 0
    while (index < shown.length) {
      const block = shown[index]
      if (block.kind === 'tool' && block.status === 'completed') {
        let end = index + 1
        while (
          end < shown.length &&
          shown[end].kind === 'tool' &&
          (shown[end] as Extract<Block, { kind: 'tool' }>).status === 'completed' &&
          (shown[end] as Extract<Block, { kind: 'tool' }>).name === block.name
        ) {
          end += 1
        }
        const length = end - index
        if (length >= 3) {
          const run = { id: `run|${block.name}|${block.title}`, name: block.name, length, start: index }
          for (let cursor = index; cursor < end; cursor += 1) byIndex.set(cursor, run)
        }
        index = end
      } else {
        index += 1
      }
    }
    return byIndex
  }, [shown])

  const loadEarlier = () => {
    const element = eventsRef.current
    const before = element?.scrollHeight ?? 0
    setWindowSize((size) => size + PAGE_BLOCKS)
    requestAnimationFrame(() => {
      if (!element) return
      element.scrollTop += element.scrollHeight - before
    })
  }

  const busy = status === 'running' || status === 'starting'
  const wasBusyRef = useRef(false)
  useEffect(() => {
    if (wasBusyRef.current && !busy) {
      setInspectorRefresh((count) => count + 1)
    }
    wasBusyRef.current = busy
  }, [busy])
  const inspectorSessionRow = useMemo(() => {
    if (targetRow) return targetRow
    if (!liveSessionId) return undefined
    return index.rows.find((row) => row.sessionId === liveSessionId)
  }, [targetRow, liveSessionId, index.rows])
  pendingPermissionIdRef.current =
    blocks.find((block) => block.kind === 'permission' && !block.answered)?.id ?? null
  const pendingCount = blocks.filter(
    (block) => block.kind === 'permission' && !block.answered,
  ).length

  const pendingPermission = blocks.find(
    (block): block is Extract<Block, { kind: 'permission' }> =>
      block.kind === 'permission' && !block.answered,
  )
  const awaitingApproval = blocks.some((block) => block.kind === 'permission' && !block.answered)
  const runState: RunState =
    status === 'exited'
      ? 'error'
      : awaitingApproval
        ? 'approval'
        : busy
          ? 'running'
          : blocks.length > 0
            ? 'done'
            : 'idle'
  const contextPct = usage && usage.size > 0 ? Math.round((usage.used / usage.size) * 100) : null
  const segments = cwd.split(/[\\/]/).filter(Boolean)
  const project = segments.length > 1 ? segments[segments.length - 1] : cwd || 'no folder'
  const started = blocks.length > 0
  const firstAsk = blocks.find((block) => block.kind === 'user')
  const asked = firstAsk && firstAsk.kind === 'user' ? firstAsk.text.replace(/\s+/g, ' ').trim() : ''
  const fallbackTitle = targetRow ? sessionLabel(targetRow) : 'Session'
  const sessionTitle = asked ? (asked.length > 46 ? `${asked.slice(0, 46)}…` : asked) : fallbackTitle

  /** The composer ring is a state readout, never a decoration: every class below maps to a
   *  real run state. `done` is a one-second event, not a permanent state. */
  const composerState = celebrating
    ? 'done'
    : runState === 'approval'
      ? 'approval'
      : runState === 'error'
        ? 'error'
        : busy
          ? 'thinking'
          : 'idle'

  /** The composer grows with the draft up to a cap, then scrolls. */
  const grow = (element: HTMLTextAreaElement) => {
    element.style.height = 'auto'
    element.style.height = `${Math.min(200, Math.max(44, element.scrollHeight))}px`
  }

  const composer = (dock: boolean) => (
    <div class="composer fx-composer" data-fx-state={composerState}>
      <div class="cmp-glow" aria-hidden="true" />
      <div class="cmp-sweep" aria-hidden="true" />
      {!dock && (
        <div class="cmp-head">
          <button
            type="button"
            class="chip"
            title={`${cwd} — click to change folder`}
            onClick={async () => {
              try {
                const picked = await openDialog({
                  directory: true,
                  multiple: false,
                  title: 'Choose the folder the agent works in',
                })
                if (typeof picked === 'string' && picked) {
                  setCwd(picked)
                  // a chosen folder is the working folder: keep it for new sessions
                  writeSetting('cwd', picked)
                }
              } catch {
                /* the picker is a Tauri capability; a browser build simply has none */
              }
            }}
          >
            <Icon name="folder" size={12} />
            <span>{project}</span>
            <Icon name="chevdown" size={11} />
          </button>
          <span class="spacer" />
        </div>
      )}
      {cmdOpen && cmdList.length > 0 && (
        <div class="cmd-pop" role="listbox" aria-label="Commands">
          {cmdList.map((command, index) => (
            <button
              key={command.name}
              class={`cmd-row${index === Math.min(cmdIndex, cmdList.length - 1) ? ' on' : ''}`}
              role="option"
              aria-selected={index === Math.min(cmdIndex, cmdList.length - 1)}
              onMouseDown={(event) => {
                event.preventDefault()
                completeCommand(command.name)
              }}
            >
              <span class="cmd-name">/{command.name}</span>
              {command.hint && <span class="cmd-hint">{command.hint}</span>}
              <span class="cmd-desc">{command.description}</span>
            </button>
          ))}
        </div>
      )}
      <div class="cmp-body">
        <textarea
          class="cmp-input"
          rows={dock ? 1 : 3}
          style={dock ? 'min-height:44px;padding-top:11px' : undefined}
          placeholder={
            busy
              ? 'working — press stop to interrupt'
              : dock
                ? 'Reply, or steer the run… Type / for skills.'
                : 'Describe the task. Type / for skills · Enter to send.'
          }
          value={draft}
          aria-label="Message the agent"
          data-mochi-composer="true"
          ref={inputRef}
          onInput={(e) => {
            const element = e.currentTarget as HTMLTextAreaElement
            setDraft(element.value)
            setCmdHidden(false)
            setCmdIndex(0)
            if (element.value.startsWith('/') && commands.length === 0) void ensureCatalog()
            grow(element)
          }}
          onKeyDown={(e) => {
            if (cmdOpen && cmdList.length > 0) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setCmdIndex((index) => Math.min(cmdList.length - 1, index + 1))
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setCmdIndex((index) => Math.max(0, index - 1))
                return
              }
              if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
                const pick = cmdList[Math.min(cmdIndex, cmdList.length - 1)]
                if (pick) {
                  e.preventDefault()
                  completeCommand(pick.name)
                  return
                }
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setCmdHidden(true)
                return
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault()
              void send()
            }
            if (e.key === 'Escape' && busy) void stop()
          }}
        />
      </div>
      <div class="cmp-foot">
        <button
          class="tool-btn"
          aria-label="Attach"
          title="Attach files — their paths are added to the message"
          onClick={async () => {
            try {
              const picked = await openDialog({ multiple: true, title: 'Attach files' })
              const list = typeof picked === 'string' ? [picked] : Array.isArray(picked) ? picked : []
              if (list.length === 0) return
              const text = list.map((path) => (path.includes(' ') ? `"${path}"` : path)).join(' ')
              setDraft((current) => (current ? `${current.replace(/\s*$/, '')} ${text}` : text))
              requestAnimationFrame(() => inputRef.current?.focus())
            } catch {
              /* the picker is a Tauri capability; a browser build simply has none */
            }
          }}
        >
          <Icon name="clip" size={14} />
        </button>
        <Menu
          icon="hand"
          label="Approval mode"
          hint="applies to the next engine start"
          value={approval}
          options={[
            { value: 'always-ask', name: 'Always ask' },
            { value: 'yolo', name: 'YOLO', note: 'no prompts' },
          ]}
          onPick={(value) => {
            const next = value === 'yolo' ? 'yolo' : 'always-ask'
            setApproval(next)
            writeSetting('approval', next)
          }}
        />
        <Menu
          icon="spark"
          label="Model"
          value={model}
          options={modelOptions}
          facets={modelProviders}
          wide
          disabled={busy || recruiting}
          searchable
          onOpen={() => void ensureCatalog()}
          onPick={(value) => void pickModel(value)}
        />
        {thinkingOptions.length > 0 && (
          <EffortMenu
            icon="zap"
            label="Reasoning"
            value={thinkingValue}
            options={thinkingOptions}
            disabled={busy}
            onPick={(value) => void pickConfig('thinking', value)}
          />
        )}
        {modeOptions.length > 0 && (
          <div class="mode-seg" role="group" aria-label="Mode">
            <button
              class={mode !== 'plan' ? 'on' : ''}
              aria-pressed={mode !== 'plan'}
              title="Default mode"
              disabled={busy}
              onClick={() => {
                if (mode !== 'default') void pickConfig('mode', 'default')
              }}
            >
              Default
            </button>
            <button
              class={mode === 'plan' ? 'on' : ''}
              aria-pressed={mode === 'plan'}
              title="Plan mode: read-only planning"
              disabled={busy}
              onClick={() => {
                if (mode !== 'plan') void pickConfig('mode', 'plan')
              }}
            >
              Plan
            </button>
          </div>
        )}
        <span class="spacer" />
        {!dock && <span class="kbd">Enter</span>}
        {busy ? (
          <button
            class={`send ready${stopping ? ' stopping' : ''}`}
            aria-label={stopping ? 'Stopping' : 'Stop'}
            title={stopping ? 'Waiting for the engine to stop…' : 'Stop'}
            disabled={stopping}
            onClick={() => void stop()}
          >
            {stopping ? (
              <svg class="spin" viewBox="0 0 24 24" aria-hidden="true">
                <use href="#i-load" />
              </svg>
            ) : (
              <Icon name="stop" size={14} />
            )}
          </button>
        ) : (
          <button
            ref={sendRef}
            class={`send${draft.trim() && isTauri ? ' ready' : ''}`}
            aria-label="Send"
            title="Send"
            disabled={!draft.trim() || !isTauri}
            onPointerDown={ripple}
            onClick={() => {
              launch(sendRef.current)
              void send()
            }}
          >
            <Icon name="arrup" size={14} />
          </button>
        )}
      </div>
    </div>
  )

  useEffect(() => {
    if (runState === 'running' && prevStatusRef.current !== 'running') setRunSince(Date.now())
    // a real turn ended, not a replayed session: the one moment the mascot is allowed to react
    if (prevStatusRef.current === 'running' && runState === 'done' && celebrateArmedRef.current) {
      celebrateArmedRef.current = false
      celebrate()
      setCelebrating(true)
      window.setTimeout(() => setCelebrating(false), 980)
    }
    // approval pauses a run without ending it: the clock keeps counting through the wait
    if (runState === 'idle' || runState === 'done' || runState === 'error') {
      setRunSince(null)
      stoppingRef.current = false
      setStopping(false)
    }
    prevStatusRef.current = runState
  }, [runState])

  // The sidebar light follows the one session the engine is attached to. Completion fades
  // on its own inside the store; there is no per-row timer in the shell.
  useEffect(() => {
    const path = targetRow?.path ?? targetRef.session ?? null
    if (!path) return
    const live =
      status === 'exited'
        ? 'error'
        : awaitingApproval
          ? 'approval'
          : status === 'running' || status === 'starting'
            ? 'running'
            : runState === 'done'
              ? 'done'
              : null
    setSessionState(path, live)
  }, [targetRow?.path, targetRef.session, status, awaitingApproval, runState])

  useEffect(() => {
    setChrome({
      title: started ? sessionTitle : 'Workspace',
      project: started ? project : undefined,
      subtitle: cwd,
      state: runState,
      since: runSince ?? undefined,
      stopping,
      pending: pendingCount,
      tool: status === 'running' ? tool : undefined,
    })
  }, [started, sessionTitle, project, cwd, runState, runSince, stopping, pendingCount, tool, status])

  const renderTool = (block: Extract<Block, { kind: 'tool' }>, dimmed: boolean) => {
                  const open =
                    openTools[toolKey(block)] ?? (block.status === 'failed' || block.status === 'in_progress')
                  return (
                    <div key={block.id} class={`ev${dimmed ? ' ev-dim' : ''}`}>
                      <div class="ev-gut">
                        <Icon name="terminal" size={14} />
                      </div>
                      <div class="ev-body">
                        <div class={`tool${open ? ' open' : ''}`}>
                          <button
                            class="tool-hd"
                            aria-expanded={open}
                            onClick={() =>
                              setOpenTools((map) => {
                                const next = { ...map, [toolKey(block)]: !open }
                                writeOpenToolKeys(
                                  memoryKey,
                                  Object.entries(next)
                                    .filter(([, value]) => value)
                                    .map(([key]) => key),
                                )
                                return next
                              })
                            }
                          >
                            <Icon name="chevright" size={12} />
                            <span class="tool-name">{TOOL_VERB[block.name] ?? (block.name || 'Ran')}</span>
                            <span class="tool-arg">
                              {block.title
                                .replace(new RegExp(`^${block.name}\\s*:\\s*`, 'i'), '')
                                .trim() || block.locations?.join(' ') || ''}
                            </span>
                            <span class="st">
                              <Icon
                                name={block.status === 'failed' ? 'alert' : 'check'}
                                size={12}
                              />
                              <span
                                class={
                                  block.status === 'failed'
                                    ? 'bad'
                                    : block.status === 'in_progress'
                                      ? 'run'
                                      : 'ok'
                                }
                              >
                                {STATUS_TEXT[block.status] ?? block.status}
                              </span>
                              {block.startedAt !== undefined && (
                                <span class="ms">
                                  {(() => {
                                    const ms = Math.max(0, (block.endedAt ?? clock) - block.startedAt)
                                    return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
                                  })()}
                                </span>
                              )}
                            </span>
                          </button>
                          <div class="tool-bd" hidden={!open}>
                            {block.input && <pre class="code">{block.input}</pre>}
                            {block.output && <pre class="code">{block.output}</pre>}
                            {!block.input && !block.output && (
                              <pre class="code mut">no payload recorded yet</pre>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  )
                
  }

  return (
    <>
      {!started && targetRow ? (
        <div class="start">
          <div class="think" style="margin-bottom:18px">
            <svg class="spin" viewBox="0 0 24 24" aria-hidden="true">
              <use href="#i-load" />
            </svg>
            Resuming “{sessionLabel(targetRow)}”…
          </div>
          {composer(false)}
        </div>
      ) : !started ? (
        <div class="start">
          <h1 class="hero">
            <RotatingHero />
          </h1>

          <EnvDashboard cwd={cwd} />

          {composer(false)}

          <div class="quick">
            {QUICK_ACTIONS.map((action) => (
              <button
                key={action.label}
                class="qbtn magnet"
                ref={(element) => {
                  if (element) magnetize(element as HTMLElement)
                }}
                onPointerDown={ripple}
                onClick={() => {
                  setDraft(action.prompt)
                  requestAnimationFrame(() => inputRef.current?.focus())
                }}
              >
                <Icon name={action.icon} size={12} />
                {action.label}
              </button>
            ))}
          </div>

          {(() => {
            const last = lastSession()
            if (!last || last.href === location.hash) return null
            return (
              <a class="qbtn continue" href={last.href} title={last.href}>
                <Icon name="arrright" size={12} />
                <span class="name">Continue · {last.label}</span>
              </a>
            )
          })()}

          {index.recent.length > 0 && (
            <div class="recent">
              <div class="recent-label">Recent</div>
              {index.recent.map((row) => (
                <button
                  key={row.sessionId}
                  class="recent-row"
                  title={`${sessionLabel(row)} — ${row.cwd ?? row.path}`}
                  onClick={() => {
                    location.hash = `#/?session=${encodeURIComponent(row.path)}`
                  }}
                >
                  <span class="dot ok" />
                  <span class="name">{sessionLabel(row)}</span>
                  <span class="when">
                    {projectName(row)} · {relativeTime(row.modifiedMs)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div class="thread">
          <div class="timeline-col">
          <div class="events" ref={eventsRef}>
            <div class="events-inner">
              {hidden > 0 && (
                <div class="ev">
                  <div class="ev-gut">
                    <Icon name="chevdown" size={14} />
                  </div>
                  <div class="ev-body">
                    <button class="qbtn" onClick={loadEarlier}>
                      Load {Math.min(hidden, PAGE_BLOCKS)} earlier events
                      <span class="meta" style="color:var(--text-4)">{hidden} hidden</span>
                    </button>
                  </div>
                </div>
              )}
              {blocks.length >= MAX_BLOCKS && (
                <div class="ev">
                  <div class="ev-gut">
                    <Icon name="alert" size={14} />
                  </div>
                  <div class="ev-body">
                    <div class="ev-footer">showing the newest {MAX_BLOCKS} events — earlier history is not rendered</div>
                  </div>
                </div>
              )}
              {shown.map((block, index) => {
                const dimmed = findMatches !== null && !blockText(block).toLowerCase().includes(findQuery.trim().toLowerCase())
                const run = toolRuns.get(index)
                const runFirst = run && index === run.start ? (block as Extract<Block, { kind: 'tool' }>) : null
                if (run && !openRuns[run.id] && index !== run.start) return null
                const runHeader = run && index === run.start && (
                  <div key={`${run.id}-head`} class={`ev${dimmed ? ' ev-dim' : ''}`}>
                    <div class="ev-gut">
                      <Icon name="terminal" size={14} />
                    </div>
                    <div class="ev-body">
                      <button
                        class="tool-run"
                        aria-expanded={!!openRuns[run.id]}
                        onClick={() =>
                          setOpenRuns((map) => {
                            const next = { ...map, [run.id]: !map[run.id] }
                            writeOpenRunKeys(
                              memoryKey,
                              Object.entries(next)
                                .filter(([, value]) => value)
                                .map(([key]) => key),
                            )
                            return next
                          })
                        }
                      >
                        <Icon name={openRuns[run.id] ? 'chevdown' : 'chevright'} size={12} />
                        <span class="tool-name">{TOOL_VERB[run.name] ?? run.name}</span>
                        <span class="tool-arg">
                          {runFirst?.title.replace(new RegExp(`^${runFirst.name}\\s*:\\s*`, 'i'), '').trim() ||
                            runFirst?.name}
                        </span>
                        <span class="tool-count">×{run.length}</span>
                        <span class="st">
                          <Icon name="check" size={12} />
                          <span class="ok">done</span>
                        </span>
                      </button>
                    </div>
                  </div>
                )
                if (run && !openRuns[run.id] && index === run.start) return runHeader
                if (block.kind === 'user') {
                  const over = needsUserClamp(block.text)
                  const body = clampUser(block.text, !!expanded[block.id])
                  return (
                    <div key={block.id} class={`ev ev-user${dimmed ? ' ev-dim' : ''}`}>
                      <div class="ev-gut">
                        <Icon name="arrright" size={14} />
                      </div>
                      <div class="ev-body">
                        <div class="ev-kicker">
                          <span class="who">You</span>
                          <button
                            class={`msg-act${copied === block.id ? ' copied' : ''}`}
                            aria-label="Copy message"
                            title="Copy message"
                            onPointerDown={ripple}
                            onClick={(event) => {
                              ripple(event)
                              void navigator.clipboard.writeText(block.text)
                              setCopied(block.id)
                              window.setTimeout(() => setCopied(null), 900)
                            }}
                          >
                            <Icon name={copied === block.id ? 'check' : 'copy'} size={12} />
                          </button>
                        </div>
                        <div class="said">{body}</div>
                        {over && (
                          <button
                            class="qbtn show-more"
                            onClick={() =>
                              setExpanded((map) => ({ ...map, [block.id]: !map[block.id] }))
                            }
                          >
                            {expanded[block.id] ? 'Show less' : `Show all ${block.text.length.toLocaleString()} chars`}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                }
                if (block.kind === 'assistant') {
                  return (
                    <div key={block.id} class={`ev ev-assistant${dimmed ? ' ev-dim' : ''}`}>
                      <div class="ev-gut">
                        <Icon name="spark" size={14} />
                      </div>
                      <div class="ev-body">
                        <div class="ev-kicker">
                          <span class="who">Agent</span>
                          <button
                            class={`msg-act${copied === block.id ? ' copied' : ''}`}
                            aria-label="Copy message"
                            title="Copy message"
                            onPointerDown={ripple}
                            onClick={(event) => {
                              ripple(event)
                              void navigator.clipboard.writeText(block.text)
                              setCopied(block.id)
                              window.setTimeout(() => setCopied(null), 900)
                            }}
                          >
                            <Icon name={copied === block.id ? 'check' : 'copy'} size={12} />
                          </button>
                        </div>
                        <Markdown text={block.text} />
                      </div>
                    </div>
                  )
                }
                if (block.kind === 'thought') {
                  const live = index === shown.length - 1 && (status === 'running' || status === 'starting')
                  // Live reasoning is worth watching; finished reasoning is a footnote, so it is a
                  // single chevron plus one dim line until the reader asks for it.
                  const open = live ? expanded[block.id] !== false : expanded[block.id] === true
                  return (
                    <div key={block.id} class={`ev ev-thought${dimmed ? ' ev-dim' : ''}`}>
                      <div class="ev-gut">
                        {live ? (
                          <Icon name="load" size={14} />
                        ) : (
                          <Icon name="spark" size={14} />
                        )}
                      </div>
                      <div class="ev-body">
                        <button
                          type="button"
                          class="think-hd"
                          aria-expanded={open}
                          title={open ? 'Collapse reasoning' : 'Expand reasoning'}
                          onClick={() =>
                            setExpanded((map) => ({ ...map, [block.id]: !open }))
                          }
                        >
                          <Icon name="chevright" size={11} />
                          <span class="who">Thinking</span>
                          {!open && <span class="think-hint">{thoughtHint(block.text)}</span>}
                        </button>
                        {open && (
                          <div class="think">
                            <Markdown text={capThought(block.text)} />
                          </div>
                        )}
                      </div>
                    </div>
                  )
                }
                if (block.kind === 'tool') {
                  return runHeader ? (
                    <>
                      {runHeader}
                      {renderTool(block, dimmed)}
                    </>
                  ) : (
                    renderTool(block, dimmed)
                  )
                }
                if (block.kind === 'permission') {
                  return (
                    <div key={block.id} class={`ev${dimmed ? ' ev-dim' : ''}`}>
                      <div class="ev-gut">
                        <Icon name="hand" size={14} />
                      </div>
                      <div class="ev-body">
                        <div class={`approve${block.answered ? ' done' : ''}`}>
                          <div class="approve-hd">
                            <Icon name="hand" size={14} />
                            {block.title}
                            {!block.answered && pendingCount > 1 && (
                              <span class="approve-idx">
                                {pendingPermissionIdRef.current === block.id
                                  ? `first of ${pendingCount}`
                                  : `+${pendingCount} more waiting`}
                              </span>
                            )}
                          </div>
                          {block.command && <div class="approve-cmd">{block.command}</div>}
                          {block.answered ? (
                            <div class="answered">
                              <Icon name="check" size={12} />
                              {block.options.find((option) => option.optionId === block.answered)?.name ??
                                block.answered}
                            </div>
                          ) : (
                            <div class="approve-btns" role="group" aria-label={block.title}>
                              {block.options.map((option, i) => (
                                <button
                                  key={option.optionId}
                                  class={`b ${option.kind.startsWith('allow') ? (i === 0 ? 'primary' : 'ghost') : 'plain'}`}
                                  onClick={() => void answer(block, option.optionId)}
                                >
                                  {option.name}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                }
                if (block.kind === 'error') {
                  const { message, detail } = errorParts(block.text)
                  return (
                    <div key={block.id} class={`ev${dimmed ? ' ev-dim' : ''}`}>
                      <div class="ev-gut">
                        <Icon name="alert" size={14} />
                      </div>
                      <div class="ev-body">
                        <div class="ev-error">
                          <div class="ev-error-msg">{message}</div>
                          {detail && (
                            <details class="ev-error-more">
                              <summary>details</summary>
                              <pre>{detail}</pre>
                            </details>
                          )}
                        </div>
                        <button
                          class="ev-error-copy"
                          title="Copy the full error for a bug report"
                          onClick={() => {
                            void navigator.clipboard.writeText(block.text)
                            setCopiedError(block.id)
                            window.setTimeout(
                              () => setCopiedError((id) => (id === block.id ? null : id)),
                              1600,
                            )
                          }}
                        >
                          {copiedError === block.id ? 'copied' : 'copy'}
                        </button>
                      </div>
                    </div>
                  )
                }
                return (
                  <div key={block.id} class={`ev${dimmed ? ' ev-dim' : ''}`}>
                    <div class="ev-gut">
                      <Icon name="check" size={14} />
                    </div>
                    <div class="ev-body">
                      <div class="ev-footer">{block.text}</div>
                    </div>
                  </div>
                )
              })}
              {shown.length === 0 && (
                <div class="thread-empty">
                  <p>Nothing here yet.</p>
                  <p class="thread-empty-sub">Send a prompt below — this session starts empty.</p>
                </div>
              )}
              <div ref={endRef} />
            </div>
            {!following && (
              <button
                class="jump"
                onClick={() => {
                  const element = eventsRef.current
                  element?.scrollTo({ top: element.scrollHeight, behavior: 'smooth' })
                  stickRef.current = true
                  setFollowing(true)
                  setUnseen(0)
                }}
              >
                <Icon name="chevdown" size={12} />
                {unseen > 0 ? `${unseen} new` : 'Jump to latest'}
              </button>
            )}
          </div>

          {findOpen && (
            <div class="findbar" role="search">
              <Icon name="search" size={12} />
              <input
                ref={findInputRef}
                type="search"
                value={findQuery}
                placeholder="Find in this thread"
                aria-label="Find in thread"
                onInput={(event) => setFindQuery((event.currentTarget as HTMLInputElement).value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    setFindOpen(false)
                    setFindQuery('')
                    findIndexRef.current = 0
                    inputRef.current?.focus()
                  } else if (event.key === 'Enter') {
                    event.preventDefault()
                    jumpToMatch(event.shiftKey ? -1 : 1)
                  }
                }}
              />
              {findMatches !== null && (
                <span class="find-count">
                  {findMatches} match{findMatches === 1 ? '' : 'es'}
                </span>
              )}
              <button
                class="find-close"
                aria-label="Close find"
                title="Close (Esc)"
                onClick={() => {
                  setFindOpen(false)
                  setFindQuery('')
                  inputRef.current?.focus()
                }}
              >
                <Icon name="x" size={12} />
              </button>
            </div>
          )}
          <div class="dock">
            <div class="dock-inner">{composer(true)}</div>
          </div>
          </div>

          <SessionInspector
            open={sideOpen}
            sessionPath={inspectorSessionRow?.path ?? previewRow?.path}
            sessionTitle={inspectorSessionRow?.title?.trim() || sessionTitle}
            cwd={cwd}
            status={status}
            model={model}
            mode={mode}
            thinking={thinkingValue}
            usage={usage}
            toolStats={toolStats}
            touchedFiles={touchedFiles}
            plan={plan}
            fileSizeBytes={inspectorSessionRow?.size ?? previewRow?.size}
            lastUserText={lastUserText}
            lastTurnFailed={lastTurnFailed}
            busy={busy}
            refreshKey={inspectorRefresh}
            onRetry={() => {
              if (lastUserText) void sendText(lastUserText)
            }}
            onClose={closeInspector}
          />
        </div>
      )}
      <ConfirmDialog
        open={!!pendingPermission && pendingPermission.id !== dismissedPermission}
        title="Approval needed"
        icon="hand"
        onDismiss={() => setDismissedPermission(pendingPermission?.id ?? null)}
        actions={(pendingPermission?.options ?? []).map((option, index) => ({
          label: option.name,
          kind: option.kind.startsWith('allow')
            ? index === 0
              ? 'primary'
              : 'ghost'
            : 'plain',
          onClick: () => {
            if (!pendingPermission) return
            setDismissedPermission(pendingPermission.id)
            void answer(pendingPermission, option.optionId)
          },
        }))}
      >
        {pendingPermission && (
          <>
            <p class="dialog-lead">{pendingPermission.title}</p>
            {pendingPermission.command && <pre class="dialog-cmd">{pendingPermission.command}</pre>}
            <p>
              The agent is waiting. Dismissing leaves the request in the timeline so you can decide
              there later.
            </p>
          </>
        )}
      </ConfirmDialog>

    </>
  )
}
