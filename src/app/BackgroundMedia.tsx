/**
 * The wallpaper layer: one image or one muted looping video, behind every route.
 *
 * Three rules keep it cheap, because a desktop wallpaper is the easiest way to turn an idle app
 * into a space heater: nothing is mounted when no file is chosen, playback stops as soon as the
 * window is hidden or unfocused (and stays paused at Motion = Off, which leaves the first frame
 * on screen), and the file is streamed instead of being decoded into the heap.
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import { useFx } from './fx'
import { BACKGROUND_EVENT, readBackground, type BackgroundSpec } from './background'

export function BackgroundMedia() {
  const [spec, setSpec] = useState<BackgroundSpec | null>(() => readBackground())
  const fx = useFx()
  const videoRef = useRef<HTMLVideoElement>(null)
  const still = fx.effective === 'off'

  // Settings writes the choice and fires an event; "storage" covers a second window.
  useEffect(() => {
    const sync = () => setSpec(readBackground())
    window.addEventListener(BACKGROUND_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(BACKGROUND_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])

  // The main column paints 97% opaque, which would swallow a wallpaper whole; the flag lets the
  // stylesheet thin it out only while a file is actually chosen.
  useEffect(() => {
    const root = document.documentElement
    if (spec) root.dataset.bg = 'on'
    else delete root.dataset.bg
    return () => {
      delete root.dataset.bg
    }
  }, [spec?.path])

  useEffect(() => {
    const video = videoRef.current
    if (!video) return
    const sync = () => {
      const awake = document.visibilityState === 'visible' && document.hasFocus() && !still
      if (awake) void video.play().catch(() => {})
      else video.pause()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    window.addEventListener('focus', sync)
    window.addEventListener('blur', sync)
    return () => {
      document.removeEventListener('visibilitychange', sync)
      window.removeEventListener('focus', sync)
      window.removeEventListener('blur', sync)
    }
  }, [spec?.url, still])

  // Motion = Off: decode exactly one frame so the wallpaper is a still, not a black hole.
  useEffect(() => {
    const video = videoRef.current
    if (!video || !still) return
    const show = () => {
      try {
        video.currentTime = 0.01
      } catch {
        /* metadata not ready; the autoplay path never needs this */
      }
    }
    if (video.readyState >= 1) show()
    else video.addEventListener('loadedmetadata', show, { once: true })
    return () => video.removeEventListener('loadedmetadata', show)
  }, [still, spec?.url])

  // No file, or a browser build without the asset protocol: the abstract canvas stays alone.
  if (!spec || !spec.url) return null

  return (
    <div class="bg-media" style={`--bg-dim:${spec.dim}`} aria-hidden="true">
      {spec.kind === 'video' ? (
        <video
          ref={videoRef}
          class="bg-media-el"
          src={spec.url}
          muted
          loop
          playsInline
          autoplay={!still}
          preload="metadata"
          disablePictureInPicture
          tabIndex={-1}
        />
      ) : (
        <img class="bg-media-el" src={spec.url} alt="" decoding="async" />
      )}
    </div>
  )
}
