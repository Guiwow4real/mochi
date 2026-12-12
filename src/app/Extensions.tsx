/**
 * Extensions: the three machine-level things the agent inherits — skills, MCP servers and
 * rule files. Toggling edits the real files OMP reads; the browser build uses demo data.
 */
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { Icon } from './icons'
import { setChrome } from './chromeStore'
import { readSetting } from './memory'
import { useSessionStore } from './sessionStore'
import {
  isDesktop,
  readExtensions,
  toggleExtension,
  type ExtensionMcp,
  type ExtensionRule,
  type ExtensionSkill,
  type ExtensionsReport,
} from './extensionApi'
import { ExtensionEditor, type EditorTarget } from './ExtensionEditor'

type Kind = 'skills' | 'mcp' | 'rules'

const empty: ExtensionsReport = { skills: [], mcp: [], rules: [] }

export function Extensions() {
  const { rows } = useSessionStore()
  const cwd = readSetting('cwd') ?? rows.find((row) => row.cwd)?.cwd ?? ''
  const [report, setReport] = useState<ExtensionsReport>(empty)
  const [query, setQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  const filterRef = useRef<HTMLInputElement>(null)

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      setReport(await readExtensions(cwd))
    } catch (cause) {
      setError(String(cause))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setChrome({ title: 'Extensions', subtitle: 'Skills · MCP · Rules' })
  }, [])

  useEffect(() => {
    let live = true
    setLoading(true)
    readExtensions(cwd)
      .then((next) => {
        if (live) setReport(next)
      })
      .catch((cause) => {
        if (live) setError(String(cause))
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [cwd])

  const needle = query.trim().toLowerCase()
  const match = (value: string) => !needle || value.toLowerCase().includes(needle)
  const skills = useMemo(
    () =>
      report.skills.filter(
        (skill) => match(skill.name) || match(skill.source) || match(skill.path),
      ),
    [report.skills, needle],
  )
  const mcp = useMemo(
    () => report.mcp.filter((server) => match(server.name) || match(server.kind)),
    [report.mcp, needle],
  )
  const rules = useMemo(
    () =>
      report.rules.filter(
        (rule) => match(rule.name) || match(rule.scope) || match(rule.path),
      ),
    [report.rules, needle],
  )
  const enabled = [
    ...report.skills.filter((item) => item.enabled),
    ...report.mcp.filter((item) => item.enabled),
    ...report.rules.filter((item) => item.enabled),
  ].length
  const total = report.skills.length + report.mcp.length + report.rules.length

  const toggle = async (kind: Kind, item: ExtensionSkill | ExtensionMcp | ExtensionRule) => {
    const next = !item.enabled
    const key = kind === 'rules' ? `rule:${(item as ExtensionRule).path}` : `${kind}:${item.name}`
    setBusy(key)
    setError(null)
    try {
      if (kind === 'skills') {
        const skill = item as ExtensionSkill
        await toggleExtension({
          kind: 'skill',
          name: skill.name,
          source: skill.source,
          enabled: next,
        })
      } else if (kind === 'mcp') {
        await toggleExtension({ kind: 'mcp', name: (item as ExtensionMcp).name, enabled: next })
      } else {
        await toggleExtension({ kind: 'rule', path: (item as ExtensionRule).path, enabled: next })
      }
      if (isDesktop) {
        setReport(await readExtensions(cwd))
      } else {
        setReport((current) => ({
          ...current,
          [kind]: current[kind].map((entry) => {
            if (kind === 'rules') {
              const rule = entry as ExtensionRule
              if (rule.path !== (item as ExtensionRule).path) return entry
              return {
                ...rule,
                enabled: next,
                path: next ? rule.path.replace(/\.disabled$/, '') : `${rule.path}.disabled`,
              }
            }
            return entry.name === item.name ? { ...entry, enabled: next } : entry
          }),
        }))
      }
    } catch (cause) {
      setError(String(cause))
    } finally {
      setBusy(null)
    }
  }

  const section = (kind: Kind, title: string, count: number) => (
    <section class="ext-section">
      <div class="ext-section-head">
        <h2>{title}</h2>
        <span>{count}</span>
        <button
          class="ext-add"
          aria-label={`Add ${title}`}
          title={`Add ${title}`}
          onClick={() => setEditor({ kind, item: null })}
        >
          <Icon name="plus" size={12} />
        </button>
      </div>
      {kind === 'skills' && (
        <div class="ext-list">
          {skills.length === 0 ? (
            <div class="ext-empty">{needle ? 'No match' : 'No skills found'}</div>
          ) : (
            skills.map((skill) => {
              const key = `skills:${skill.name}`
              return (
                <div
                  key={`${skill.source}-${skill.name}`}
                  class="ext-row"
                  data-enabled={skill.enabled}
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditor({ kind: 'skills', item: skill })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setEditor({ kind: 'skills', item: skill })
                    }
                  }}
                >
                  <div class="ext-main">
                    <div class="ext-name" title={skill.path}>{skill.name}</div>
                    <div class="ext-meta">{skill.source === 'managed-skills' ? 'managed' : 'skills'}</div>
                  </div>
                  <button
                    class="ext-switch"
                    role="switch"
                    aria-checked={skill.enabled}
                    aria-label={`${skill.enabled ? 'Disable' : 'Enable'} ${skill.name}`}
                    title={skill.enabled ? 'Disable skill' : 'Enable skill'}
                    disabled={busy === key}
                    onClick={(event) => {
                      event.stopPropagation()
                      void toggle('skills', skill)
                    }}
                  />
                </div>
              )
            })
          )}
        </div>
      )}
      {kind === 'mcp' && (
        <div class="ext-list">
          {mcp.length === 0 ? (
            <div class="ext-empty">{needle ? 'No match' : 'No MCP servers configured'}</div>
          ) : (
            mcp.map((server) => {
              const key = `mcp:${server.name}`
              return (
                <div
                  key={server.name}
                  class="ext-row"
                  data-enabled={server.enabled}
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditor({ kind: 'mcp', item: server })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setEditor({ kind: 'mcp', item: server })
                    }
                  }}
                >
                  <div class="ext-main">
                    <div class="ext-name">{server.name}</div>
                    <div class="ext-meta">{server.kind}</div>
                  </div>
                  <button
                    class="ext-switch"
                    role="switch"
                    aria-checked={server.enabled}
                    aria-label={`${server.enabled ? 'Disable' : 'Enable'} ${server.name}`}
                    title={server.enabled ? 'Disable server' : 'Enable server'}
                    disabled={busy === key}
                    onClick={(event) => {
                      event.stopPropagation()
                      void toggle('mcp', server)
                    }}
                  />
                </div>
              )
            })
          )}
        </div>
      )}
      {kind === 'rules' && (
        <div class="ext-list">
          {rules.length === 0 ? (
            <div class="ext-empty">{needle ? 'No match' : 'No rule files found'}</div>
          ) : (
            rules.map((rule) => {
              const key = `rule:${rule.path}`
              return (
                <div
                  key={rule.path}
                  class="ext-row"
                  data-enabled={rule.enabled}
                  role="button"
                  tabIndex={0}
                  onClick={() => setEditor({ kind: 'rules', item: rule })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setEditor({ kind: 'rules', item: rule })
                    }
                  }}
                >
                  <div class="ext-main">
                    <div class="ext-name" title={rule.path}>{rule.name}</div>
                    <div class="ext-meta">{rule.scope}</div>
                  </div>
                  <button
                    class="ext-switch"
                    role="switch"
                    aria-checked={rule.enabled}
                    aria-label={`${rule.enabled ? 'Disable' : 'Enable'} ${rule.name}`}
                    title={rule.enabled ? 'Disable rule file' : 'Enable rule file'}
                    disabled={busy === key}
                    onClick={(event) => {
                      event.stopPropagation()
                      void toggle('rules', rule)
                    }}
                  />
                </div>
              )
            })
          )}
        </div>
      )}
    </section>
  )

  return (
    <div class="extensions">
      <header class="ext-head">
        <div>
          <h1>Extensions</h1>
          <p>Skills, MCP servers, and rule files the agent can use. Changes apply to new engine sessions.</p>
        </div>
        <button class="qbtn" disabled={loading} onClick={() => void load()}>
          <Icon name="zap" size={12} />
          {loading ? 'Reading…' : 'Refresh'}
        </button>
      </header>

      <div class="ext-toolbar">
        <div class="ext-search">
          <Icon name="search" size={12} />
          <input
            ref={filterRef}
            value={query}
            placeholder="Filter extensions"
            aria-label="Filter extensions"
            onInput={(event) => setQuery((event.currentTarget as HTMLInputElement).value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                setQuery('')
                ;(event.currentTarget as HTMLInputElement).blur()
              }
            }}
          />
          {query && (
            <button
              class="ext-clear"
              aria-label="Clear filter"
              title="Clear filter"
              onClick={() => {
                setQuery('')
                filterRef.current?.focus()
              }}
            >
              <Icon name="x" size={11} />
            </button>
          )}
        </div>
        <span class="ext-summary">
          {enabled} of {total} enabled
        </span>
      </div>

      {error && <div class="ext-error">{error}</div>}

      <div class="ext-grid">
        {section('skills', 'Skills', skills.length)}
        {section('mcp', 'MCP servers', mcp.length)}
        {section('rules', 'Rules', rules.length)}
      </div>

      <ExtensionEditor
        cwd={cwd}
        target={editor}
        onClose={() => setEditor(null)}
        onSaved={() => void load()}
      />
    </div>
  )
}
