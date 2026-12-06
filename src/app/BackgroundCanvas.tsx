/**
 * One low-resolution 2D canvas behind the app: a warm noise gradient and a slowly drifting
 * grid. The frame rate is capped at 30, all drawing stops when the window is unfocused,
 * minimised or hidden, and the whole layer disappears at FX = Off.
 */
import { useEffect, useRef } from 'preact/hooks'
import { useChrome } from './chromeStore'

const MAX_FPS = 30
const FRAME_MS = 1000 / MAX_FPS

export function BackgroundCanvas() {
  const ref = useRef<HTMLCanvasElement>(null)
  const chrome = useChrome()
  const activityRef = useRef(0.25)

  useEffect(() => {
    activityRef.current =
      chrome.state === 'running' ? 1 : chrome.state === 'approval' ? 0.7 : chrome.state === 'error' ? 0.45 : 0.25
  }, [chrome.state])

  useEffect(() => {
    const canvas = ref.current
    const context = canvas?.getContext('2d')
    if (!canvas || !context) return
    let frame = 0
    let last = 0
    let paused = false
    let level = document.documentElement.dataset.fx ?? 'calm'

    const resize = () => {
      canvas.width = Math.min(760, Math.max(420, Math.round(window.innerWidth / 2)))
      canvas.height = Math.min(460, Math.max(260, Math.round(window.innerHeight / 2)))
    }
    resize()
    window.addEventListener('resize', resize)

    const onFx = (event: Event) => {
      level = (event as CustomEvent<string>).detail
      if (level === 'off') context.clearRect(0, 0, canvas.width, canvas.height)
      if (level === 'off') stop()
      else schedule()
    }
    const onVisibility = () => {
      paused = document.visibilityState !== 'visible'
      if (paused) stop()
      else schedule()
    }
    const onBlur = () => {
      paused = true
      stop()
    }
    const onFocus = () => {
      paused = document.visibilityState !== 'visible'
      if (!paused) schedule()
    }
    const onFxPaused = (event: Event) => {
      paused = (event as CustomEvent<boolean>).detail
      if (paused) stop()
      else schedule()
    }
    window.addEventListener('mochi:fx', onFx)
    window.addEventListener('mochi:fx-paused', onFxPaused)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)

    // A small static noise tile, generated once; it is the only texture in the app.
    const tile = document.createElement('canvas')
    tile.width = 96
    tile.height = 96
    const tileContext = tile.getContext('2d')
    if (tileContext) {
      const image = tileContext.createImageData(96, 96)
      for (let index = 0; index < image.data.length; index += 4) {
        const value = 160 + Math.random() * 95
        image.data[index] = value
        image.data[index + 1] = value * 0.84
        image.data[index + 2] = value * 0.92
        image.data[index + 3] = Math.random() * 9
      }
      tileContext.putImageData(image, 0, 0)
    }
    const pattern = context.createPattern(tile, 'repeat')

    const stop = () => {
      if (frame) cancelAnimationFrame(frame)
      frame = 0
    }
    const schedule = () => {
      if (!frame && !paused && level !== 'off') frame = requestAnimationFrame(draw)
    }

    const draw = (now: number) => {
      frame = 0
      if (paused || level === 'off') return
      if (now - last < FRAME_MS) {
        schedule()
        return
      }
      last = now
      const width = canvas.width
      const height = canvas.height
      const t = now / 1000
      const drift = t * activityRef.current
      context.clearRect(0, 0, width, height)

      const wash = context.createLinearGradient(0, 0, 0, height)
      wash.addColorStop(0, 'rgba(255,245,248,0.018)')
      wash.addColorStop(1, 'rgba(255,245,248,0)')
      context.fillStyle = wash
      context.fillRect(0, 0, width, height)

      const step = 54
      context.strokeStyle = 'rgba(255,232,242,0.018)'
      context.lineWidth = 1
      context.beginPath()
      const offsetX = ((drift * 3.2) % step) - step
      const offsetY = ((Math.sin(drift * 0.02) * 30 + drift * 0.8) % step) - step
      for (let x = offsetX; x < width; x += step) {
        context.moveTo(x, 0)
        context.lineTo(x, height)
      }
      for (let y = offsetY; y < height; y += step) {
        context.moveTo(0, y)
        context.lineTo(width, y)
      }
      context.stroke()

      if (pattern) {
        context.save()
        context.globalAlpha = 0.35
        context.translate((drift * 1.3) % 96, (drift * 0.7) % 96)
        context.fillStyle = pattern
        context.fillRect(-96, -96, width + 192, height + 192)
        context.restore()
      }
      schedule()
    }
    schedule()

    return () => {
      stop()
      window.removeEventListener('resize', resize)
      window.removeEventListener('mochi:fx', onFx)
      window.removeEventListener('mochi:fx-paused', onFxPaused)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  return <canvas ref={ref} class="bg-canvas" aria-hidden="true" />
}
