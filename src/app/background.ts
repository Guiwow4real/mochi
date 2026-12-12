/**
 * Custom backdrop: the choice, and how a file on disk becomes something the webview may draw.
 *
 * Only the path is stored. The bytes are streamed by the asset protocol (`convertFileSrc`), which
 * is the whole trick: a 130 MB Wallpaper Engine export never enters the JS heap, and the window can
 * still be closed without waiting for a copy to finish.
 */
import { convertFileSrc } from '@tauri-apps/api/core'
import { readSetting, writeSetting } from './memory'

export type BackgroundKind = 'image' | 'video'

export type BackgroundSpec = {
  path: string
  kind: BackgroundKind
  /** What the webview actually loads; empty when the asset protocol is unavailable (browser dev). */
  url: string
  /** 0..1 — how much of the wallpaper shows through the theme's own backdrop. */
  dim: number
}

/** Fired on `window` after the choice changes, so the layer repaints without a restart. */
export const BACKGROUND_EVENT = 'mochi:background'

export const DEFAULT_BACKGROUND_DIM = 0.55

const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'ogg', 'mkv'])
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'avif', 'gif', 'bmp'])

/** Extensions the picker offers; also what `backgroundKind` accepts. */
export const BACKGROUND_EXTENSIONS = [...IMAGE_EXT, ...VIDEO_EXT]

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

export function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function backgroundKind(path: string): BackgroundKind | null {
  const ext = extensionOf(path)
  if (VIDEO_EXT.has(ext)) return 'video'
  if (IMAGE_EXT.has(ext)) return 'image'
  return null
}

export function readBackgroundDim(): number {
  const raw = Number(readSetting('backgroundDim'))
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_BACKGROUND_DIM
  return Math.min(1, raw)
}

export function writeBackgroundDim(dim: number) {
  writeSetting('backgroundDim', String(Math.min(1, Math.max(0, dim))))
  window.dispatchEvent(new Event(BACKGROUND_EVENT))
}

export function readBackground(): BackgroundSpec | null {
  const path = readSetting('background')
  if (!path) return null
  const kind = backgroundKind(path)
  if (!kind) return null
  // A browser build has no asset protocol; the setting is kept, the layer simply stays empty.
  const url = isTauri ? convertFileSrc(path) : ''
  return { path, kind, url, dim: readBackgroundDim() }
}

export function writeBackground(path: string | null) {
  writeSetting('background', path || null)
  window.dispatchEvent(new Event(BACKGROUND_EVENT))
}
