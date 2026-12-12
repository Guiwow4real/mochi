/**
 * The notice host: bottom-right pills that fade after a few seconds and can be dismissed.
 *
 * It subscribes rather than owning state, so anything — a command error, the wallpaper follower —
 * can speak without threading a callback through the component tree.
 */
import { useEffect, useState } from 'preact/hooks'
import { Icon } from './icons'
import { subscribeNotices, type Notice } from './notify'

const LIFETIME_MS = 9_000

export function ToastHost() {
  const [items, setItems] = useState<Notice[]>([])

  useEffect(() => {
    const timers = new Map<number, number>()
    const drop = (id: number) => {
      const timer = timers.get(id)
      if (timer !== undefined) window.clearTimeout(timer)
      timers.delete(id)
      setItems((list) => list.filter((notice) => notice.id !== id))
    }
    const off = subscribeNotices((notice) => {
      // Two is enough to read; a third would cover the composer.
      setItems((list) => [...list.slice(-1), notice])
      timers.set(
        notice.id,
        window.setTimeout(() => drop(notice.id), LIFETIME_MS),
      )
    })
    return () => {
      off()
      for (const timer of timers.values()) window.clearTimeout(timer)
    }
  }, [])

  if (items.length === 0) return null

  return (
    <div class="toasts" role="status" aria-live="polite">
      {items.map((notice) => (
        <div key={notice.id} class={`toast ${notice.tone}`}>
          <Icon name={notice.tone === 'warn' ? 'alert' : 'check'} size={14} />
          <span class="toast-text">{notice.text}</span>
          <button
            type="button"
            class="toast-x"
            aria-label="Dismiss"
            onClick={() => setItems((list) => list.filter((entry) => entry.id !== notice.id))}
          >
            <Icon name="x" size={11} />
          </button>
        </div>
      ))}
    </div>
  )
}
