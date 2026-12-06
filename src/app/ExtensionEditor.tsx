/**
 * One editor for all three extension kinds. It writes the same SKILL.md / rule file /
 * mcp.json entry the CLI consumes; create, edit and delete are explicit here.
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon } from './icons'
import {
  deleteExtension,
  readExtension,
  saveExtension,
  type ExtensionMcp,
  type ExtensionRule,
  type ExtensionSkill,
} from './extensionApi'

export type EditorTarget =
  | { kind: 'skills'; item: ExtensionSkill | null }
  | { kind: 'mcp'; item: ExtensionMcp | null }
  | { kind: 'rules'; item: ExtensionRule | null }

const KIND = { skills: 'skill', mcp: 'mcp', rules: 'rule' } as const
const TITLE = { skills: 'skill', mcp: 'MCP server', rules: 'rule file' } as const
const RULE_NAMES = [
  'AGENTS.md',
  'RULES.md',
  'CLAUDE.md',
  '.cursorrules',
  '.github/copilot-instructions.md',
  'APPEND_SYSTEM.md',
]

export function ExtensionEditor(props: {
  cwd: string
  target: EditorTarget | null
  onClose: () => void
  onSaved: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [name, setName] = useState('')
  const [source, setSource] = useState('skills')
  const [scope, setScope] = useState('project')
  const [content, setContent] = useState('')
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const item = props.target?.item ?? null
  const kind = props.target?.kind ?? 'skills'

  useEffect(() => {
    const dialog = ref.current
    if (!dialog || !props.target) return
    if (!dialog.open) dialog.showModal()
    setError(null)
    setConfirmDelete(false)
    setName(item?.name ?? (kind === 'rules' ? 'AGENTS.md' : ''))
    setSource('skills')
    setScope('project')
    if (!item) {
      setContent(
        kind === 'mcp'
          ? JSON.stringify({ type: 'stdio', command: '', args: [], env: {} }, null, 2)
          : kind === 'skills'
            ? '# New skill\n\nDescribe when the agent should use this skill.\n'
            : '# Rules\n\n',
      )
      setLoading(false)
      return
    }
    if (kind === 'skills') {
      const skill = item as ExtensionSkill
      setSource(skill.source)
    }
    if (kind === 'rules') {
      setScope((item as ExtensionRule).scope)
    }
    setLoading(true)
    let live = true
    readExtension({
      kind: KIND[kind],
      path: (item as ExtensionSkill | ExtensionRule).path,
      name: item.name,
    })
      .then((text) => {
        if (live) setContent(text)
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
    // the item identity is the target; content state is intentionally reset on every open
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.target])

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (!props.target && dialog.open) dialog.close()
  }, [props.target])

  const close = () => {
    ref.current?.close()
    props.onClose()
  }

  const save = async () => {
    if (!props.target || saving) return
    if (!name.trim()) {
      setError('Name is required.')
      return
    }
    setSaving(true)
    setError(null)
    try {
      await saveExtension(props.cwd, {
        kind: KIND[kind],
        name: name.trim(),
        content,
        path: (item as ExtensionSkill | ExtensionRule | null)?.path,
        source: kind === 'skills' ? source : undefined,
        scope: kind === 'rules' ? scope : undefined,
        create: !item,
      })
      props.onSaved()
      close()
    } catch (cause) {
      setError(String(cause))
    } finally {
      setSaving(false)
    }
  }

  const remove = async () => {
    if (!item || saving) return
    setSaving(true)
    setError(null)
    try {
      await deleteExtension({
        kind: KIND[kind],
        path: (item as ExtensionSkill | ExtensionRule).path,
        name: item.name,
      })
      props.onSaved()
      close()
    } catch (cause) {
      setError(String(cause))
    } finally {
      setSaving(false)
    }
  }

  return (
    <dialog
      ref={ref}
      class="dialog ext-dialog"
      aria-labelledby="ext-dialog-title"
      onClose={() => props.onClose()}
      onCancel={(event) => {
        event.preventDefault()
        close()
      }}
    >
      <div class="dialog-head">
        <Icon name={kind === 'skills' ? 'spark' : kind === 'mcp' ? 'grid' : 'file'} size={14} />
        <h2 id="ext-dialog-title">
          {item ? 'Edit' : 'New'} {TITLE[kind]}
        </h2>
        <button class="dialog-x" aria-label="Close" title="Close (Esc)" onClick={close}>
          <Icon name="x" size={14} />
        </button>
      </div>

      <div class="dialog-body ext-form">
        {error && <div class="ext-error">{error}</div>}
        {kind === 'rules' && !item ? (
          <label class="ext-field">
            <span>File</span>
            <select
              class="ext-input"
              value={name}
              onChange={(event) => setName((event.currentTarget as HTMLSelectElement).value)}
            >
              {RULE_NAMES.map((rule) => (
                <option key={rule} value={rule}>
                  {rule}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <label class="ext-field">
            <span>Name</span>
            <input
              class="ext-input"
              value={name}
              disabled={!!item || saving}
              spellcheck={false}
              autofocus={!item}
              onInput={(event) => setName((event.currentTarget as HTMLInputElement).value)}
            />
          </label>
        )}

        {kind === 'skills' && !item && (
          <label class="ext-field">
            <span>Source</span>
            <select
              class="ext-input"
              value={source}
              onChange={(event) => setSource((event.currentTarget as HTMLSelectElement).value)}
            >
              <option value="skills">skills</option>
              <option value="managed-skills">managed-skills</option>
            </select>
          </label>
        )}

        {kind === 'rules' && !item && (
          <label class="ext-field">
            <span>Scope</span>
            <select
              class="ext-input"
              value={scope}
              onChange={(event) => setScope((event.currentTarget as HTMLSelectElement).value)}
            >
              <option value="project">project</option>
              <option value="agent">agent config</option>
            </select>
          </label>
        )}

        <label class="ext-field ext-field-grow">
          <span>{kind === 'mcp' ? 'Server JSON' : kind === 'skills' ? 'SKILL.md' : 'File content'}</span>
          <textarea
            class="ext-textarea"
            value={content}
            spellcheck={false}
            disabled={loading || saving}
            onInput={(event) => setContent((event.currentTarget as HTMLTextAreaElement).value)}
            onKeyDown={(event) => {
              if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
                event.preventDefault()
                void save()
              }
            }}
          />
        </label>
      </div>

      <div class="dialog-actions ext-actions">
        {item && !confirmDelete && (
          <button class="b danger" disabled={saving} onClick={() => setConfirmDelete(true)}>
            Delete
          </button>
        )}
        {item && confirmDelete && (
          <div class="ext-confirm">
            <span>Delete this {TITLE[kind]}?</span>
            <button class="b plain" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
            <button class="b danger" disabled={saving} onClick={() => void remove()}>
              Delete
            </button>
          </div>
        )}
        <span class="spacer" />
        <button class="b ghost" disabled={saving} onClick={close}>
          Cancel
        </button>
        <button class="b primary" disabled={saving || loading} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </dialog>
  )
}
