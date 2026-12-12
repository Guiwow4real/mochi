import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import { highlightLines, languageOf } from './highlight'
import { useHljs } from './hljs'
import { readSetting, writeSetting } from './memory'
import {
  cacheHitPercent,
  formatBytes,
  formatCost,
  formatTokens,
  inferContextWindow,
  listWorkspaceFiles,
  readGitFileDiff,
  readGitWorkspace,
  readSessionMetrics,
  readWorkspaceFile,
  type FilePreview,
  type GitWorkspace,
  type SessionMetrics,
  type WorkspaceEntry,
} from './inspector'

type PlanEntry = { content: string; status: string; priority?: string }

type ViewerTarget = {
  path: string
  mode: 'diff' | 'file'
}

export function SessionInspector(props: {
  open: boolean
  sessionPath?: string
  sessionTitle: string
  cwd: string
  status: string
  model: string
  mode: string
  thinking: string
  usage: { used: number; size: number; cost: number; currency: string } | null
  toolStats: { count: number; failed: number; running: number; elapsed: number } | null
  touchedFiles: Array<{ path: string; ok: boolean; count: number }>
  plan: PlanEntry[]
  fileSizeBytes?: number
  lastUserText?: string
  lastTurnFailed: boolean
  busy: boolean
  refreshKey: number
  onRetry: () => void
  onClose?: () => void
}) {
  const [tab, setTab] = useState<'diff' | 'files' | 'plan'>('diff')
  const [metrics, setMetrics] = useState<SessionMetrics | null>(null)
  const [git, setGit] = useState<GitWorkspace>({ repo: false, branch: '', root: '', files: [] })
  const [subDir, setSubDir] = useState('')
  const [entries, setEntries] = useState<WorkspaceEntry[]>([])
  const [fileFilter, setFileFilter] = useState('')
  const [viewer, setViewer] = useState<ViewerTarget | null>(null)
  const [diffText, setDiffText] = useState<string>('')
  const [filePreview, setFilePreview] = useState<FilePreview | null>(null)
  const [viewerLoading, setViewerLoading] = useState(false)
  const [viewerError, setViewerError] = useState<string | null>(null)
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  // Markdown files open as a rendered page; the switch flips to the source rows.
  const [mdSource, setMdSource] = useState(false)
  const [gitLoading, setGitLoading] = useState(false)
  const [width, setWidth] = useState<number>(() => {
    const raw = Number(readSetting('inspectorWidth'))
    const max = Math.max(280, Math.floor(window.innerWidth * 0.5))
    return Number.isFinite(raw) && raw > 0 ? Math.min(max, Math.max(280, raw)) : 344
  })
  const [resizing, setResizing] = useState(false)
  const dragRef = useRef<{ startX: number; startW: number } | null>(null)

  const copyText = (key: string, value: string) => {
    if (!value) return
    void navigator.clipboard.writeText(value)
    setCopiedKey(key)
    window.setTimeout(() => setCopiedKey((curr) => (curr === key ? null : curr)), 1100)
  }

  // Resizable left edge: up to half the window, and pulling past the minimum closes the rail.
  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      if (!dragRef.current) return
      const raw = dragRef.current.startW + (dragRef.current.startX - event.clientX)
      if (raw < 220) {
        dragRef.current = null
        setResizing(false)
        document.body.style.cursor = ''
        document.body.style.userSelect = ''
        props.onClose?.()
        return
      }
      const max = Math.max(280, Math.floor(window.innerWidth * 0.5))
      setWidth(Math.min(max, Math.max(280, raw)))
    }
    const onUp = () => {
      if (!dragRef.current) return
      dragRef.current = null
      setResizing(false)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [props.onClose])

  useEffect(() => {
    const clamp = () => {
      const max = Math.max(280, Math.floor(window.innerWidth * 0.5))
      setWidth((current) => Math.min(max, Math.max(280, current)))
    }
    clamp()
    window.addEventListener('resize', clamp)
    return () => window.removeEventListener('resize', clamp)
  }, [props.open])

  useEffect(() => {
    writeSetting('inspectorWidth', String(width))
  }, [width])

  const loadSummary = () => {
    let alive = true
    void readSessionMetrics(props.sessionPath, props.cwd)
      .then((data) => {
        if (alive) setMetrics(data)
      })
      .catch(() => {
        if (alive) setMetrics(null)
      })
    setGitLoading(true)
    void readGitWorkspace(props.cwd)
      .then((data) => {
        if (alive) setGit(data)
      })
      .catch(() => {
        if (alive) setGit({ repo: false, branch: '', root: '', files: [] })
      })
      .finally(() => {
        if (alive) setGitLoading(false)
      })
    return () => {
      alive = false
    }
  }

  useEffect(() => {
    if (!props.open) return
    return loadSummary()
  }, [props.open, props.sessionPath, props.cwd, props.refreshKey])

  // Reset directory browser and open viewer when switching working folders.
  useEffect(() => {
    setSubDir('')
    setFileFilter('')
    setViewer(null)
  }, [props.cwd])

  useEffect(() => {
    if (!props.open || tab !== 'files' || !props.cwd) return
    let alive = true
    void listWorkspaceFiles(props.cwd, subDir)
      .then((list) => {
        if (alive) setEntries(list)
      })
      .catch(() => {
        if (alive) setEntries([])
      })
    return () => {
      alive = false
    }
  }, [props.open, tab, props.cwd, subDir, props.refreshKey])

  useEffect(() => {
    if (!viewer || !props.open) return
    let alive = true
    setViewerLoading(true)
    setViewerError(null)
    if (viewer.mode === 'diff') {
      void readGitFileDiff(props.cwd, viewer.path)
        .then((text) => {
          if (alive) setDiffText(text)
        })
        .catch((err) => {
          if (alive) setViewerError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (alive) setViewerLoading(false)
        })
    } else {
      void readWorkspaceFile(props.cwd, viewer.path)
        .then((preview) => {
          if (alive) setFilePreview(preview)
        })
        .catch((err) => {
          if (alive) setViewerError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (alive) setViewerLoading(false)
        })
    }
    return () => {
      alive = false
    }
  }, [viewer?.path, viewer?.mode, props.open, props.cwd, props.refreshKey])

  const effectiveTitle = (metrics?.title || props.sessionTitle || 'Session').trim()
  const effectiveModel = props.model || metrics?.model || '—'

  // Context Window: live ACP usage wins, otherwise fall back to latest JSONL promptTokens + inferred window.
  const ctxUsed =
    props.usage && props.usage.used > 0
      ? props.usage.used
      : (metrics?.lastPromptTokens ?? 0)
  const ctxWindow =
    props.usage && props.usage.size > 0
      ? props.usage.size
      : inferContextWindow(effectiveModel, ctxUsed)
  const ctxPct =
    ctxWindow && ctxWindow > 0 && ctxUsed > 0
      ? Math.min(100, Math.round((ctxUsed / ctxWindow) * 100))
      : null

  // Cost & Cache Hit: combine JSONL totals and live ACP update.
  const totalCost = Math.max(metrics?.totalCost ?? 0, props.usage?.cost ?? 0)
  const currency = props.usage?.currency || 'USD'
  const cachePct = cacheHitPercent(metrics)

  const folderParts = props.cwd.split(/[\\/]/).filter(Boolean)
  const folderName = folderParts.length > 0 ? folderParts[folderParts.length - 1] : props.cwd || 'No folder'

  const gitFileSet = useMemo(() => new Set(git.files.map((f) => f.path)), [git.files])

  const filteredEntries = useMemo(() => {
    const q = fileFilter.trim().toLowerCase()
    if (!q) return entries
    return entries.filter((entry) => entry.name.toLowerCase().includes(q))
  }, [entries, fileFilter])

  const filteredTouched = useMemo(() => {
    const q = fileFilter.trim().toLowerCase()
    const base = props.touchedFiles.map((file) => {
      const rel =
        props.cwd && file.path.startsWith(props.cwd)
          ? file.path.slice(props.cwd.length).replace(/^[\\/]/, '').replace(/\\/g, '/')
          : file.path
      return { ...file, rel }
    })
    if (!q) return base
    return base.filter((file) => file.rel.toLowerCase().includes(q))
  }, [props.touchedFiles, props.cwd, fileFilter])

  const diffLines = useMemo(() => {
    if (!diffText) return []
    return diffText.split('\n').map((line) => {
      if (line.startsWith('@@')) return { kind: 'hunk', line }
      if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ') || line.startsWith('index ')) {
        return { kind: 'meta', line }
      }
      if (line.startsWith('+')) return { kind: 'add', line }
      if (line.startsWith('-')) return { kind: 'del', line }
      return { kind: 'context', line }
    })
  }, [diffText])

  // Highlighted rows, one per line: the gutter stays a plain column, so line numbers never
  // drift from the code no matter what the tokenizer emits.
  // `hljs` loads off the entry chunk, so `useHljs` is what repaints a file opened before the
  // grammars land — the rows arrive plain and are highlighted on the next pass.
  const hljs = useHljs()
  const fileHtml = useMemo(() => {
    if (!filePreview || filePreview.binary) return []
    return highlightLines(filePreview.content, languageOf(filePreview.path, hljs), hljs)
  }, [filePreview, hljs])

  const viewerName = viewer ? viewer.path.split(/[\\/]/).pop() || viewer.path : ''
  const viewerHasDiff = viewer ? gitFileSet.has(viewer.path.replace(/\\/g, '/')) : false
  const viewerIsMarkdown = /\.(md|markdown|mdx)$/i.test(viewerName)

  // A new file opens in its natural mode: rendered for markdown, source for everything else.
  useEffect(() => {
    setMdSource(false)
  }, [viewer?.path, viewer?.mode])

  return (
    <aside
      class={`side${props.open ? '' : ' closed'}${resizing ? ' resizing' : ''}`}
      style={`--side-w:${width}px`}
      aria-label="Inspector"
      aria-hidden={!props.open}
    >
      <div
        class="side-resize"
        aria-hidden="true"
        onMouseDown={(event) => {
          event.preventDefault()
          setResizing(true)
          dragRef.current = { startX: event.clientX, startW: width }
          document.body.style.cursor = 'col-resize'
          document.body.style.userSelect = 'none'
        }}
        onDblClick={() => setWidth(344)}
      />

      <div class="side-summary">
        <div class="side-title-row">
          <span class={`dot ${props.status === 'running' || props.status === 'starting' ? 'run' : props.status === 'exited' ? 'err' : 'idle'}`} />
          <div class="side-title" title={effectiveTitle}>{effectiveTitle}</div>
        </div>

        <div class="side-folder" title={props.cwd || 'No folder selected'}>
          <Icon name="folder" size={12} />
          <span class="side-folder-name">{folderName}</span>
          {props.cwd && <span class="side-folder-path">{props.cwd}</span>}
          {props.cwd && (
            <button
              type="button"
              class="side-icon-btn"
              title="Copy folder path"
              aria-label="Copy folder path"
              onClick={() => copyText('cwd', props.cwd)}
            >
              <Icon name={copiedKey === 'cwd' ? 'check' : 'copy'} size={11} />
            </button>
          )}
        </div>

        <div class="side-ctx">
          <div class="side-ctx-hd">
            <span class="side-lbl">Context Window</span>
            <span class="side-ctx-val mono">
              {ctxUsed > 0
                ? ctxWindow
                  ? `${formatTokens(ctxUsed)} / ${formatTokens(ctxWindow)}${ctxPct !== null ? ` · ${ctxPct}%` : ''}`
                  : `${formatTokens(ctxUsed)} tok`
                : '—'}
            </span>
          </div>
          <div
            class={`side-meter${ctxPct !== null && ctxPct >= 85 ? ' bad' : ctxPct !== null && ctxPct >= 60 ? ' warn' : ''}`}
            role="meter"
            aria-label="Context window used"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={ctxPct ?? 0}
          >
            <span
              class="side-meter-fill"
              style={`transform:scaleX(${ctxPct !== null ? Math.min(1, Math.max(0, ctxPct / 100)) : 0})`}
            />
          </div>
        </div>

        <div class="side-kpis">
          <div class="side-kpi" title="Prompt cache hit ratio (cacheRead / (input + cacheRead))">
            <span class="side-lbl">Cache hit</span>
            <strong class="mono">{cachePct !== null ? `${cachePct.toFixed(1)}%` : '—'}</strong>
            <span class="side-sub mono">
              {metrics && metrics.cacheReadTokens > 0
                ? `${formatTokens(metrics.cacheReadTokens)} cached`
                : 'no cache yet'}
            </span>
          </div>
          <div class="side-kpi" title="Accumulated token cost across this session">
            <span class="side-lbl">Costs</span>
            <strong class="mono">{totalCost > 0 || metrics ? formatCost(totalCost, currency) : '—'}</strong>
            <span class="side-sub mono">
              {metrics && (metrics.inputTokens > 0 || metrics.outputTokens > 0)
                ? `${formatTokens(metrics.inputTokens)} in · ${formatTokens(metrics.outputTokens)} out`
                : props.fileSizeBytes
                  ? `${(props.fileSizeBytes / (1024 * 1024)).toFixed(1)} MB log`
                  : '0 tok'}
            </span>
          </div>
        </div>

        <div class="side-meta-line">
          <span class="mono" title={effectiveModel}>{effectiveModel.split('/').pop()}</span>
          {props.thinking && <span>· {props.thinking}</span>}
          {props.mode && <span>· {props.mode}</span>}
          {props.toolStats && (
            <span class="mono">
              · {props.toolStats.count} tools{props.toolStats.failed > 0 ? ` (${props.toolStats.failed} err)` : ''}
            </span>
          )}
        </div>

        {props.lastUserText && !props.busy && props.lastTurnFailed && (
          <button
            class="b ghost side-cta"
            title={props.lastUserText.slice(0, 120)}
            onClick={props.onRetry}
          >
            Retry last prompt
          </button>
        )}
      </div>

      <div class="side-tabs" role="tablist" aria-label="Workspace tools">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'diff'}
          class={tab === 'diff' ? 'on' : ''}
          onClick={() => {
            setTab('diff')
            if (viewer?.mode === 'file' && !viewerHasDiff) setViewer(null)
          }}
        >
          <span>Git diff</span>
          {git.files.length > 0 && <span class="side-badge">{git.files.length}</span>}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'files'}
          class={tab === 'files' ? 'on' : ''}
          onClick={() => setTab('files')}
        >
          <span>File Viewer</span>
          {props.touchedFiles.length > 0 && <span class="side-badge">{props.touchedFiles.length}</span>}
        </button>
        {props.plan.length > 0 && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'plan'}
            class={tab === 'plan' ? 'on' : ''}
            onClick={() => setTab('plan')}
          >
            <span>Plan</span>
            <span class="side-badge">
              {props.plan.filter((entry) => entry.status === 'completed').length}/{props.plan.length}
            </span>
          </button>
        )}
      </div>

      <div class="side-workbench">
        {viewer && tab !== 'plan' ? (
          <div class="side-viewer">
            <div class="side-viewer-hd">
              <button
                type="button"
                class="side-icon-btn"
                title="Back to list"
                aria-label="Back to list"
                onClick={() => setViewer(null)}
              >
                <Icon name="arrleft" size={12} />
              </button>
              <span class="side-viewer-name mono" title={viewer.path}>{viewerName}</span>
              <div class="side-viewer-acts">
                {viewerHasDiff && (
                  <div class="side-mode-pill">
                    <button
                      type="button"
                      class={viewer.mode === 'diff' ? 'on' : ''}
                      onClick={() => setViewer({ ...viewer, mode: 'diff' })}
                    >
                      Diff
                    </button>
                    <button
                      type="button"
                      class={viewer.mode === 'file' ? 'on' : ''}
                      onClick={() => setViewer({ ...viewer, mode: 'file' })}
                    >
                      File
                    </button>
                  </div>
                )}
                {viewer.mode === 'file' && viewerIsMarkdown && !filePreview?.binary && (
                  <div class="side-mode-pill">
                    <button
                      type="button"
                      class={mdSource ? '' : 'on'}
                      aria-pressed={!mdSource}
                      onClick={() => setMdSource(false)}
                    >
                      Preview
                    </button>
                    <button
                      type="button"
                      class={mdSource ? 'on' : ''}
                      aria-pressed={mdSource}
                      onClick={() => setMdSource(true)}
                    >
                      Source
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  class="side-icon-btn"
                  title="Copy content"
                  aria-label="Copy content"
                  onClick={() => copyText('viewer', viewer.mode === 'diff' ? diffText : (filePreview?.content ?? ''))}
                >
                  <Icon name={copiedKey === 'viewer' ? 'check' : 'copy'} size={11} />
                </button>
              </div>
            </div>

            {viewerLoading ? (
              <div class="side-empty">Loading…</div>
            ) : viewerError ? (
              <div class="side-empty bad">{viewerError}</div>
            ) : viewer.mode === 'diff' ? (
              <div class="side-viewer-bd">
                {diffLines.length === 0 ? (
                  <div class="side-empty">No diff output</div>
                ) : (
                  <div class="side-diff-code">
                    {diffLines.map((row, index) => (
                      <div key={index} class={`sdl ${row.kind}`}>{row.line || ' '}</div>
                    ))}
                  </div>
                )}
              </div>
            ) : filePreview?.binary ? (
              <div class="side-empty">Binary file ({formatBytes(filePreview.size)})</div>
            ) : (
              <div class="side-viewer-bd">
                {filePreview && (
                  <div class="side-file-meta mono">
                    <span>{filePreview.lines} lines · {formatBytes(filePreview.size)}</span>
                    {filePreview.truncated && <span>truncated</span>}
                  </div>
                )}
                {viewerIsMarkdown && !mdSource ? (
                  <div class="side-md">
                    <Markdown text={filePreview?.content ?? ''} />
                  </div>
                ) : (
                  <div class="side-code">
                    {fileHtml.map((html, index) => (
                      <div key={index} class="scl">
                        <span class="scl-n">{index + 1}</span>
                        <span class="scl-c" dangerouslySetInnerHTML={{ __html: html || ' ' }} />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : tab === 'diff' ? (
          <div class="side-pane">
            <div class="side-pane-hd">
              {git.repo ? (
                <>
                  <span class="side-branch">
                    <Icon name="branch" size={11} />
                    <span>{git.branch}</span>
                  </span>
                  <span class="side-sub mono">
                    {git.files.length > 0 ? `${git.files.length} changed` : 'clean'}
                  </span>
                </>
              ) : (
                <span class="side-sub">No git repository</span>
              )}
              <button
                type="button"
                class="side-icon-btn right"
                title="Refresh git status"
                aria-label="Refresh git status"
                onClick={() => void loadSummary()}
              >
                <Icon name="load" size={11} />
              </button>
            </div>
            {git.repo && git.files.length === 0 && !gitLoading && (
              <div class="side-empty">Working tree is clean.</div>
            )}
            {git.files.length > 0 && (
              <ul class="side-diff-list">
                {git.files.map((file) => {
                  const slash = file.path.lastIndexOf('/')
                  const name = slash >= 0 ? file.path.slice(slash + 1) : file.path
                  const dir = slash >= 0 ? file.path.slice(0, slash) : ''
                  return (
                    <li key={file.path}>
                      <button
                        type="button"
                        class="side-diff-row"
                        title={file.path}
                        onClick={() => setViewer({ path: file.path, mode: 'diff' })}
                      >
                        <span class={`git-st st-${file.status === '?' ? 'u' : file.status.toLowerCase()}`}>
                          {file.status}
                        </span>
                        <span class="side-diff-info">
                          <span class="side-diff-name">{name}</span>
                          {dir && <span class="side-diff-dir">{dir}</span>}
                        </span>
                        <span class="side-diff-stat mono">
                          {file.added > 0 && <span class="add">+{file.added}</span>}
                          {file.deleted > 0 && <span class="del">-{file.deleted}</span>}
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        ) : tab === 'files' ? (
          <div class="side-pane">
            <div class="side-filter">
              <Icon name="search" size={11} />
              <input
                type="search"
                value={fileFilter}
                placeholder="Filter files…"
                aria-label="Filter files"
                onInput={(e) => setFileFilter((e.currentTarget as HTMLInputElement).value)}
              />
              {fileFilter && (
                <button
                  type="button"
                  class="side-icon-btn"
                  aria-label="Clear filter"
                  onClick={() => setFileFilter('')}
                >
                  <Icon name="x" size={11} />
                </button>
              )}
            </div>

            {subDir === '' && filteredTouched.length > 0 && (
              <div class="side-group">
                <div class="side-group-h">Session touched</div>
                <ul class="side-files">
                  {filteredTouched.map((file) => (
                    <li key={file.path} class={file.ok ? '' : 'bad'}>
                      <button
                        type="button"
                        class="side-file-btn"
                        title={file.path}
                        onClick={() => setViewer({ path: file.path, mode: 'file' })}
                      >
                        <Icon name="file" size={11} />
                        <span class="name">{file.rel}</span>
                        {file.count > 1 && <span class="count">{file.count}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div class="side-group">
              <div class="side-crumb">
                <button
                  type="button"
                  class="side-crumb-btn"
                  disabled={!subDir}
                  onClick={() => setSubDir('')}
                >
                  {folderName}
                </button>
                {subDir && (
                  <>
                    <span class="sep">/</span>
                    <span class="side-crumb-cur mono" title={subDir}>{subDir}</span>
                    <button
                      type="button"
                      class="side-icon-btn right"
                      title="Parent folder"
                      aria-label="Parent folder"
                      onClick={() => {
                        const idx = subDir.lastIndexOf('/')
                        setSubDir(idx > 0 ? subDir.slice(0, idx) : '')
                      }}
                    >
                      <Icon name="arrleft" size={11} />
                    </button>
                  </>
                )}
              </div>
              {filteredEntries.length === 0 ? (
                <div class="side-empty">{props.cwd ? 'No files' : 'Pick a folder to browse files.'}</div>
              ) : (
                <ul class="side-files">
                  {filteredEntries.map((entry) => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        class="side-file-btn"
                        title={entry.path}
                        onClick={() => {
                          if (entry.isDir) {
                            setSubDir(entry.path)
                            setFileFilter('')
                          } else {
                            setViewer({ path: entry.path, mode: 'file' })
                          }
                        }}
                      >
                        <Icon name={entry.isDir ? 'folder' : 'file'} size={11} />
                        <span class="name">{entry.name}</span>
                        <span class="count">
                          {entry.isDir ? <Icon name="chevright" size={11} /> : formatBytes(entry.size)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        ) : (
          <div class="side-pane">
            <ol class="side-plan">
              {props.plan.map((entry, index) => (
                <li class={entry.status} key={`${index}-${entry.content.slice(0, 12)}`}>
                  {entry.status === 'completed' ? (
                    <Icon name="check" size={11} />
                  ) : entry.status === 'in_progress' ? (
                    <svg class="spin" viewBox="0 0 24 24" aria-hidden="true">
                      <use href="#i-load" />
                    </svg>
                  ) : (
                    <span class="plan-dot" />
                  )}
                  <span>{entry.content}</span>
                  {entry.priority && entry.priority !== 'medium' && (
                    <span class="plan-pri">{entry.priority}</span>
                  )}
                </li>
              ))}
            </ol>
          </div>
        )}
      </div>
    </aside>
  )
}
