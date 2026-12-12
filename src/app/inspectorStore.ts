/**
 * Inspector visibility is shared by the session page and the window caption. Both live in
 * different trees, so a tiny store keeps the title-bar switch and the rail in lockstep.
 */
import { useEffect, useState } from 'preact/hooks'
import { readSetting, writeSetting } from './memory'

let open = readSetting('inspector') !== 'closed'
let available = false
const listeners = new Set<() => void>()

function emit() {
  for (const listener of listeners) listener()
}

export function setInspectorOpen(next: boolean) {
  if (open === next) return
  open = next
  writeSetting('inspector', next ? 'open' : 'closed')
  emit()
}

export function toggleInspector() {
  setInspectorOpen(!open)
}

export function setInspectorAvailable(next: boolean) {
  if (available === next) return
  available = next
  emit()
}

export function useInspector(): {
  open: boolean
  available: boolean
  setOpen: (next: boolean) => void
  toggle: () => void
} {
  const [, bump] = useState(0)
  useEffect(() => {
    const listener = () => bump((n) => n + 1)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, [])
  return { open, available, setOpen: setInspectorOpen, toggle: toggleInspector }
}
