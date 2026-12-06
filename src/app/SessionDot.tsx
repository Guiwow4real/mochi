/**
 * The sidebar light. Animation is opt-in only when the row is actually in the scroll
 * viewport: a 315-session list costs zero compositor work for the 300 rows off screen.
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import type { SessionState } from './runStore'

const LABEL: Record<SessionState, string> = {
  running: 'Running',
  approval: 'Waiting for you',
  done: 'Done',
  error: 'Failed',
}

export function SessionDot(props: { state?: SessionState }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [inView, setInView] = useState(false)

  useEffect(() => {
    const element = ref.current
    if (!element || !props.state) return
    const root = element.closest('.sb-scroll')
    const observer = new IntersectionObserver(
      (entries) => setInView(entries.some((entry) => entry.isIntersecting)),
      { root: root instanceof HTMLElement ? root : null, rootMargin: '64px 0px' },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [props.state])

  return (
    <span
      ref={ref}
      class="sdot"
      data-state={props.state ?? 'idle'}
      data-inview={inView ? 'true' : 'false'}
      role={props.state ? 'status' : undefined}
      aria-label={props.state ? LABEL[props.state] : undefined}
      aria-hidden={props.state ? undefined : 'true'}
      title={props.state ? LABEL[props.state] : undefined}
    />
  )
}
