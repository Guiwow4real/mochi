/**
 * Motion helpers borrowed from the ui-moments vocabulary (ripple, magnet, launch) — the
 * pieces that make a press feel physical. All of them are transform/opacity only, all of them
 * are skipped under `prefers-reduced-motion`.
 */
const reduceMotion = () =>
  typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** A ripple that starts where the pointer pressed, not in the middle of the button. */
export function ripple(event: { currentTarget: EventTarget | null; clientX: number; clientY: number }) {
  const target = event.currentTarget as HTMLElement | null
  if (!target || reduceMotion()) return
  const rect = target.getBoundingClientRect()
  const x = ((event.clientX - rect.left) / rect.width) * 100
  const y = ((event.clientY - rect.top) / rect.height) * 100
  target.style.setProperty('--rx', `${x}%`)
  target.style.setProperty('--ry', `${y}%`)
  target.classList.remove('rippling')
  // restart the animation even when presses come faster than its duration
  void target.offsetWidth
  target.classList.add('rippling')
  window.setTimeout(() => target.classList.remove('rippling'), 520)
}

/**
 * Magnetic hover: an element leans a few px toward the pointer, then springs home.
 * Bounded to 4 px so it reads as attention, not as an object being dragged.
 */
export function magnetize(element: HTMLElement, strength = 4) {
  if (reduceMotion()) return () => {}
  let frame = 0
  const move = (event: PointerEvent) => {
    const rect = element.getBoundingClientRect()
    const dx = (event.clientX - (rect.left + rect.width / 2)) / (rect.width / 2)
    const dy = (event.clientY - (rect.top + rect.height / 2)) / (rect.height / 2)
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      // follow the pointer without lag: no transition while it is being tracked
      element.style.transition = 'none'
      element.style.transform = `translate(${(dx * strength).toFixed(1)}px, ${(dy * strength).toFixed(1)}px)`
    })
  }
  const reset = () => {
    cancelAnimationFrame(frame)
    // a spring back reads as the little magnet letting go; a snap reads as a glitch
    element.style.transition = 'transform 320ms cubic-bezier(.34, 1.56, .64, 1)'
    element.style.transform = ''
  }
  element.addEventListener('pointermove', move)
  element.addEventListener('pointerleave', reset)
  return () => {
    element.removeEventListener('pointermove', move)
    element.removeEventListener('pointerleave', reset)
    reset()
  }
}

/** The send arrow launches off the button before the button resets. */
export function launch(button: HTMLElement | null) {
  if (!button || reduceMotion()) return
  button.classList.remove('launched')
  void button.offsetWidth
  button.classList.add('launched')
  window.setTimeout(() => button.classList.remove('launched'), 420)
}