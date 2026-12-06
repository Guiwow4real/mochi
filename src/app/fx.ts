/**
 * Effect strength (Off / Calm / Full), one root switch for the whole window.
 *
 * Every ambient effect reads `--fx` / `--fx-*` from the root; this module only owns the
 * preference and the `data-fx` attribute the stylesheet keys off. `prefers-reduced-motion`
 * wins over the stored preference — the effective level becomes Off even if the setting
 * still says Full, so turning the OS option off restores the user's own choice.
 */
import { useEffect, useState } from 'preact/hooks'
import { readSetting, writeSetting } from './memory'

export type FxLevel = 'off' | 'calm' | 'full'
export type FxSnapshot = { pref: FxLevel; effective: FxLevel }

const KEY = 'fx'
const media =
  typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(prefers-reduced-motion: reduce)')
    : null

const isLevel = (value: unknown): value is FxLevel =>
  value === 'off' || value === 'calm' || value === 'full'

function normalise(value: string | null): FxLevel {
  return isLevel(value) ? value : 'calm'
}

let pref: FxLevel = normalise(readSetting(KEY))
const listeners = new Set<() => void>()

export function reducedMotion(): boolean {
  return !!media?.matches
}

export function effectiveFx(): FxLevel {
  return reducedMotion() ? 'off' : pref
}

function paint() {
  if (typeof document === 'undefined') return
  const effective = effectiveFx()
  const root = document.documentElement
  root.dataset.fx = effective
  root.dataset.fxPref = pref
  root.style.setProperty('--fx', effective === 'off' ? '0' : effective === 'calm' ? '0.55' : '1')
  for (const listener of listeners) listener()
  window.dispatchEvent(new CustomEvent('mochi:fx', { detail: effective }))
}

export function applyFx(next?: FxLevel) {
  if (next && isLevel(next)) pref = next
  paint()
}

export function setFx(next: FxLevel) {
  if (!isLevel(next)) return
  pref = next
  writeSetting(KEY, next)
  paint()
}

export function getFxSnapshot(): FxSnapshot {
  return { pref, effective: effectiveFx() }
}

export function initFx() {
  applyFx()
  media?.addEventListener?.('change', () => paint())
  const setPaused = (paused: boolean) => {
    document.documentElement.toggleAttribute('data-fx-paused', paused)
    window.dispatchEvent(new CustomEvent('mochi:fx-paused', { detail: paused }))
  }
  window.addEventListener('blur', () => setPaused(true))
  window.addEventListener('focus', () => setPaused(document.visibilityState !== 'visible'))
  document.addEventListener('visibilitychange', () => setPaused(document.visibilityState !== 'visible'))
}

export function useFx(): FxSnapshot & { set: (next: FxLevel) => void } {
  const [snapshot, setSnapshot] = useState<FxSnapshot>(getFxSnapshot)
  useEffect(() => {
    const update = () => setSnapshot(getFxSnapshot())
    listeners.add(update)
    update()
    return () => {
      listeners.delete(update)
    }
  }, [])
  return { ...snapshot, set: setFx }
}
