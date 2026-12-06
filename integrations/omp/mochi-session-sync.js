/**
 * Mochi → OMP CLI live sync.
 *
 * OMP's TUI reads a session once when it starts; it does not watch the JSONL. Mochi writes
 * into the same session file through ACP, so this extension tails the active session file and
 * injects entries that did not come from this CLI process as display-only custom messages.
 *
 * The injected rows set excludeFromContext, so they are visible in the TUI but never become
 * model context and never start a turn.
 */
import { closeSync, openSync, readSync, statSync } from 'node:fs'

const TICK_MS = 200
const CUSTOM_TYPE = 'mochi-session-sync'

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (part && part.type === 'text' && typeof part.text === 'string' ? part.text : ''))
    .join('')
}

function branchIds(ctx) {
  try {
    return new Set(
      (ctx.sessionManager.getBranch() ?? [])
        .map((entry) => entry?.id)
        .filter((id) => typeof id === 'string'),
    )
  } catch {
    return new Set()
  }
}

export default function mochiSessionSync(pi) {
  let timer = null
  let watched = null
  let offset = 0
  let pending = ''
  let known = new Set()

  const stop = () => {
    clearInterval(timer)
    timer = null
    watched = null
    offset = 0
    pending = ''
    known = new Set()
  }

  const inject = (role, text) => {
    try {
      pi.sendMessage(
        {
          customType: CUSTOM_TYPE,
          content: [{ type: 'text', text: `Mochi · ${role === 'user' ? 'you' : 'agent'}\n${text}` }],
          display: true,
          attribution: 'agent',
          excludeFromContext: true,
        },
        { triggerTurn: false },
      )
    } catch {
      /* the runner may be shutting down */
    }
  }

  const scan = (ctx) => {
    if (!watched) return
    let size = 0
    try {
      size = statSync(watched).size
    } catch {
      return
    }
    if (size < offset) {
      // session rewritten/rotated: restart from the top and rebuild what this CLI knows
      offset = 0
      pending = ''
      known = branchIds(ctx)
    }
    if (size === offset) return

    let chunk
    const fd = openSync(watched, 'r')
    try {
      const length = size - offset
      const buffer = Buffer.alloc(length)
      readSync(fd, buffer, 0, length, offset)
      chunk = buffer.toString('utf8')
    } finally {
      closeSync(fd)
    }
    offset = size
    pending += chunk

    const lines = pending.split('\n')
    pending = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.trim()) continue
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (!entry || typeof entry.id !== 'string') continue
      if (entry.customType === CUSTOM_TYPE) {
        known.add(entry.id)
        continue
      }
      if (known.has(entry.id)) continue
      known.add(entry.id)
      if (entry.type !== 'message') continue
      const role = entry.message?.role
      if (role !== 'user' && role !== 'assistant') continue
      const text = textOf(entry.message?.content).trim()
      if (!text) continue
      // The CLI may not have updated its in-memory branch when the file watcher fires.
      if (branchIds(ctx).has(entry.id)) continue
      inject(role, text)
    }
  }

  const install = (ctx) => {
    stop()
    if (ctx.mode !== 'tui') return
    const file = ctx.sessionManager.getSessionFile?.()
    if (!file) return
    watched = file
    known = branchIds(ctx)
    try {
      offset = statSync(file).size
    } catch {
      offset = 0
    }
    pending = ''
    timer = setInterval(() => scan(ctx), TICK_MS)
    if (typeof timer.unref === 'function') timer.unref()
  }

  pi.on('session_start', (_event, ctx) => install(ctx))
  pi.on('session_switch', (_event, ctx) => install(ctx))
  pi.on('session_branch', (_event, ctx) => install(ctx))
  pi.on('session_tree', (_event, ctx) => install(ctx))
  pi.on('session_shutdown', () => stop())
}