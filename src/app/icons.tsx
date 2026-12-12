/**
 * Icon set — one visual family, 1.5px stroke on a 24px grid (Q §6).
 *
 * A sprite is mounted once per window and every call site renders `<Icon name="…" />`, so a
 * 500-row session list costs one <use> per icon instead of a full path tree. Decorative by
 * default: `aria-hidden` unless the caller passes a `label`, in which case the icon becomes
 * an img with an accessible name.
 */
import type { JSX } from 'preact'

const PATHS: Record<string, JSX.Element> = {
  mark: <path d="M3 19V6.2c0-.5.6-.8 1-.4L12 14l8-8.2c.4-.4 1-.1 1 .4V19" />,
  plus: <path d="M12 5v14M5 12h14" />,
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M20.5 20.5L16.7 16.7" />
    </>
  ),
  zap: <path d="M13 2.5L4.5 13.5H11l-1 8 8.5-11H12l1-8z" />,
  grid: (
    <>
      <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
      <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
      <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
    </>
  ),
  folder: (
    <path d="M3.5 7.5a2 2 0 0 1 2-2h3.6l2 2.2h7.4a2 2 0 0 1 2 2v8.3a2 2 0 0 1-2 2H5.5a2 2 0 0 1-2-2V7.5z" />
  ),
  chevdown: <path d="M6 9.5l6 6 6-6" />,
  chevright: <path d="M9.5 6l6 6-6 6" />,
  dots: (
    <>
      <circle cx="5.5" cy="12" r="1.2" />
      <circle cx="12" cy="12" r="1.2" />
      <circle cx="18.5" cy="12" r="1.2" />
    </>
  ),
  arrleft: <path d="M19 12H5M11 19l-7-7 7-7" />,
  arrright: <path d="M5 12h14M13 5l7 7-7 7" />,
  help: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M9.6 9.4a2.5 2.5 0 1 1 3.6 2.3c-.7.4-1.2 1-1.2 1.8v.4" />
      <path d="M12 17h.01" />
    </>
  ),
  minus: <path d="M5 12h14" />,
  sq: <rect x="5" y="5" width="14" height="14" rx="1.5" />,
  x: <path d="M6 6l12 12M18 6L6 18" />,
  panel: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
    </>
  ),
  trash: (
    <>
      <path d="M4 7h16" />
      <path d="M9 7V5h6v2" />
      <path d="M6 7l1 12h10l1-12" />
      <path d="M10 11v4M14 11v4" />
    </>
  ),
  clip: (
    <path d="M20.4 11.6l-8 8a5 5 0 0 1-7.1-7.1l8-8a3.3 3.3 0 0 1 4.8 4.6l-8 8a1.7 1.7 0 0 1-2.4-2.4l7.3-7.3" />
  ),
  hand: (
    <>
      <path d="M9 12.5V6.6a1.6 1.6 0 0 1 3.2 0v5" />
      <path d="M12.2 11.6V5.4a1.6 1.6 0 0 1 3.2 0v6.2" />
      <path d="M15.4 11.9V8.3a1.6 1.6 0 0 1 3.2 0v5.9a6.4 6.4 0 0 1-6.4 6.4h-1A6.4 6.4 0 0 1 4.8 14v-2.4a1.6 1.6 0 0 1 3.2 0v2" />
    </>
  ),
  arrup: <path d="M12 19V5M5.5 11.5L12 5l6.5 6.5" />,
  stop: <rect x="7" y="7" width="10" height="10" rx="1.6" fill="currentColor" stroke="none" />,
  file: (
    <>
      <path d="M14 3.5H7.5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8z" />
      <path d="M14 3.5V8h4.5" />
      <path d="M9 13h6M9 16.5h4" />
    </>
  ),
  pencil: (
    <>
      <path d="M12.5 20.5H21" />
      <path d="M16.8 3.7a2.1 2.1 0 0 1 3 3L7.3 19.2l-4 1 1-4L16.8 3.7z" />
    </>
  ),
  terminal: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M7.5 9.5l3 2.5-3 2.5M13 15h4" />
    </>
  ),
  check: <path d="M20 6.5L9.2 17.3 4 12.1" />,
  alert: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 8v5" />
      <path d="M12 16h.01" />
    </>
  ),
  branch: (
    <>
      <circle cx="6.5" cy="5.5" r="2.5" />
      <circle cx="6.5" cy="18.5" r="2.5" />
      <circle cx="17.5" cy="8" r="2.5" />
      <path d="M6.5 8v8M17.5 10.5v1.4a3 3 0 0 1-3 3H9" />
    </>
  ),
  sliders: (
    <>
      <path d="M4 8h16M4 16h16" />
      <circle cx="9" cy="8" r="2.2" />
      <circle cx="15" cy="16" r="2.2" />
    </>
  ),
  spark: (
    <>
      <path d="M12 3.5l1.9 4.9 4.9 1.9-4.9 1.9L12 17.1l-1.9-4.9L5.2 10.3l4.9-1.9L12 3.5z" />
      <path d="M18.5 16.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2z" />
    </>
  ),
  load: <path d="M21 12a9 9 0 1 1-5.2-8.1" />,
  pin: (
    <>
      <path d="M9.5 3.5h5l-.7 5.1 3 3.3H7.2l3-3.3-.7-5.1z" />
      <path d="M12 12v8.5" />
    </>
  ),
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M5.5 15.5A2 2 0 0 1 4.5 13.7V6a2 2 0 0 1 2-2h7.7a2 2 0 0 1 1.8 1" />
    </>
  ),
  sync: (
    <>
      <path d="M19.5 12a7.5 7.5 0 0 1-12.9 5.2L4 14.6" />
      <path d="M4 19v-4.4h4.4" />
      <path d="M4.5 12a7.5 7.5 0 0 1 12.9-5.2L20 9.4" />
      <path d="M20 5v4.4h-4.4" />
    </>
  ),
}

/** Mount once per window; `<Icon>` refers to these symbols by id. */
export function IconSprite() {
  return (
    <svg width="0" height="0" style="position:absolute" aria-hidden="true">
      <defs>
        {Object.entries(PATHS).map(([name, paths]) => (
          <symbol key={name} id={`i-${name}`} viewBox="0 0 24 24">
            {paths}
          </symbol>
        ))}
      </defs>
    </svg>
  )
}

export function Icon(props: { name: keyof typeof PATHS | string; size?: 11 | 12 | 14 | 16; label?: string }) {
  const size = props.size ?? 16
  return (
    <svg
      class="icon"
      style={`width:${size}px;height:${size}px`}
      role={props.label ? 'img' : undefined}
      aria-label={props.label}
      aria-hidden={props.label ? undefined : 'true'}
      focusable="false"
    >
      <use href={`#i-${props.name}`} />
    </svg>
  )
}
