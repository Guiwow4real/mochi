/**
 * One-second completion toast. A small "Done" pill in the chrome corner is enough; the
 * composer already carries the green pass. Fixed to the chrome layer, never the content.
 */
import { useEffect, useState } from 'preact/hooks'
import { Icon } from './icons'

export function CelebrationLayer() {
  const [on, setOn] = useState(false)

  useEffect(() => {
    let timer = 0
    const start = () => {
      setOn(false)
      window.clearTimeout(timer)
      requestAnimationFrame(() => {
        setOn(true)
        timer = window.setTimeout(() => setOn(false), 1000)
      })
    }
    window.addEventListener('mochi:celebrate', start)
    return () => {
      window.removeEventListener('mochi:celebrate', start)
      window.clearTimeout(timer)
    }
  }, [])

  if (!on) return null
  return (
    <div class="finish-fx fx-ambient" role="status" aria-live="polite">
      <span class="finish-dot" aria-hidden="true" />
      <Icon name="check" size={12} />
      <span>Done</span>
    </div>
  )
}
