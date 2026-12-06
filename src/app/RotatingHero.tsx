/**
 * The start-page question types itself in, holds, deletes one character at a time, then
 * types the next one. Reduced-motion / FX=Off freezes the first phrase fully typed.
 */
import { useEffect, useState } from 'preact/hooks'
import { useFx } from './fx'

const PHRASES = [
  { lead: 'What are we', accent: 'working on?' },
  { lead: 'What should we', accent: 'build next?' },
  { lead: 'Where do we', accent: 'start?' },
  { lead: 'What needs', accent: 'fixing?' },
  { lead: 'What are we', accent: 'changing?' },
]

const TYPE_MIN = 42
const TYPE_MAX = 96
const DELETE_MIN = 18
const DELETE_MAX = 58
const HOLD_MS = 2600
const GAP_MS = 280

export function RotatingHero() {
  const fx = useFx()
  const [index, setIndex] = useState(0)
  const [length, setLength] = useState(PHRASES[0].lead.length + PHRASES[0].accent.length + 1)
  const [phase, setPhase] = useState<'typing' | 'holding' | 'deleting'>('typing')
  const [paused, setPaused] = useState(false)

  const phrase = PHRASES[index]
  const full = `${phrase.lead} ${phrase.accent}`

  useEffect(() => {
    if (fx.effective === 'off') {
      setIndex(0)
      setLength(PHRASES[0].lead.length + PHRASES[0].accent.length + 1)
      setPhase('holding')
      return
    }
    if (paused) return
    let timer = 0
    if (phase === 'typing') {
      if (length < full.length) {
        const wait = TYPE_MIN + Math.random() * (TYPE_MAX - TYPE_MIN)
        timer = window.setTimeout(() => setLength((value) => value + 1), wait)
      } else {
        timer = window.setTimeout(() => setPhase('deleting'), HOLD_MS)
      }
    } else if (phase === 'deleting') {
      if (length > 0) {
        const wait = DELETE_MIN + Math.random() * (DELETE_MAX - DELETE_MIN)
        timer = window.setTimeout(() => setLength((value) => value - 1), wait)
      } else {
        timer = window.setTimeout(() => {
          setIndex((value) => (value + 1) % PHRASES.length)
          setPhase('typing')
        }, GAP_MS)
      }
    }
    return () => window.clearTimeout(timer)
  }, [fx.effective, paused, phase, length, full.length])

  const chars = Array.from(full)
  const typed = chars.slice(0, length)
  return (
    <span
      class="hero-rot"
      aria-label={full}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
    >
      <span class="hero-sr">{full}</span>
      <span class="hero-typed" aria-hidden="true">
        {typed.map((char, position) => (
          <span
            key={`${position}-${char}`}
            class={position > phrase.lead.length ? 'hero-char em' : 'hero-char'}
          >
            {char}
          </span>
        ))}
        <span class="hero-caret" />
      </span>
    </span>
  )
}
