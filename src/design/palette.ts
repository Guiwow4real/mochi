/**
 * Mochi design tokens — Doc Q (2026-11-29).
 *
 * One token source, two emitted layers:
 *   1. Mochi tokens — `--bg`, `--surface`, `--text-2`, `--line`, `--accent`, `--ok`, …
 *      Authoritative; new components read these.
 *   2. Legacy alias block — `--md-sys-color-*` / `--md-shape-*` / `--md-space-*` mapped onto
 *      the Mochi tokens, so the existing call sites in design/controls.css and
 *      design/sessions.css restyle without a mechanical rename.
 *
 * Colours are hand-picked, not generated. The HCT generator only survives to render the tonal
 * ramp on the fixture page, and to keep the 10-shade tooling contract. Every text level clears
 * 4.5:1 on every surface it is used on (docs/Q §4).
 */
import { Hct, TonalPalette, argbFromHex, hexFromArgb } from '@material/material-color-utilities'

type Scheme = 'light' | 'dark'
export type Roles = Record<string, string>
export type PaletteSet = {
  seed: string
  roles: { light: Roles; dark: Roles }
  mantine: Record<string, string[]>
  tones: Record<string, Record<number, string>>
}

/* ── surfaces, lines, text ───────────────────────────────────────────────── */
const SURFACE: Record<Scheme, Record<string, string>> = {
  dark: {
    // neutral graphite, borrowed from b-launcher's dark theme: no warm or blue cast
    bg: '#0e0e0f',
    'bg-sunken': '#0a0a0a',
    surface: '#171718',
    'surface-2': '#1f1f21',
    'surface-3': '#272729',
    line: 'rgba(255,255,255,.07)',
    'line-mid': 'rgba(255,255,255,.11)',
    'line-strong': 'rgba(255,255,255,.18)',
    text: '#fafafa',
    'text-2': '#c9c9cc',
    'text-3': '#9a9a9e',
    'text-4': '#838388',
  },
  light: {
    bg: '#f6f4f0',
    'bg-sunken': '#eeebe5',
    surface: '#fffefc',
    'surface-2': '#faf8f4',
    'surface-3': '#f1eee8',
    line: 'rgba(28,24,20,.075)',
    'line-mid': 'rgba(28,24,20,.13)',
    'line-strong': 'rgba(28,24,20,.22)',
    text: '#1f1d1a', // 16.68
    'text-2': '#5c554d', //  6.61
    'text-3': '#736b61', //  5.20
    'text-4': '#7a7268', //  4.70
  },
}

/* ── accents (Q §4): all desaturated, all used only for state, focus, primary action ── */
export const ACCENT_IDS = ['lavender', 'sage', 'amber', 'clay'] as const
export type AccentId = (typeof ACCENT_IDS)[number]

type AccentSet = Record<Scheme, Record<string, string>>

const ACCENTS: Record<AccentId, AccentSet> = {
  lavender: {
    dark: {
      accent: '#a89ec9',
      'accent-2': '#bcb2dc',
      'accent-bg': 'rgba(168,158,201,.13)',
      'accent-line': 'rgba(168,158,201,.34)',
      'accent-muted': '#3d3350',
      'accent-on': '#17151c',
    },
    light: {
      accent: '#6f6398',
      'accent-2': '#5c5182',
      'accent-bg': 'rgba(111,99,152,.10)',
      'accent-line': 'rgba(111,99,152,.30)',
      'accent-muted': '#e7e2ee',
      'accent-on': '#fffefc',
    },
  },
  sage: {
    dark: {
      accent: '#8ea887',
      'accent-2': '#a2bc9b',
      'accent-bg': 'rgba(142,168,135,.13)',
      'accent-line': 'rgba(142,168,135,.34)',
      'accent-muted': '#333f30',
      'accent-on': '#141713',
    },
    light: {
      accent: '#55754f',
      'accent-2': '#456440',
      'accent-bg': 'rgba(85,117,79,.10)',
      'accent-line': 'rgba(85,117,79,.30)',
      'accent-muted': '#e4ebe1',
      'accent-on': '#fffefc',
    },
  },
  amber: {
    dark: {
      accent: '#c39c66',
      'accent-2': '#d5b183',
      'accent-bg': 'rgba(195,156,102,.13)',
      'accent-line': 'rgba(195,156,102,.34)',
      'accent-muted': '#3f3323',
      'accent-on': '#1a150e',
    },
    light: {
      accent: '#8a6427',
      'accent-2': '#74531f',
      'accent-bg': 'rgba(138,100,39,.10)',
      'accent-line': 'rgba(138,100,39,.30)',
      'accent-muted': '#f0e9db',
      'accent-on': '#fffefc',
    },
  },
  clay: {
    dark: {
      accent: '#bd8a75',
      'accent-2': '#cfa090',
      'accent-bg': 'rgba(189,138,117,.13)',
      'accent-line': 'rgba(189,138,117,.34)',
      'accent-muted': '#3d2b25',
      'accent-on': '#1b1310',
    },
    light: {
      accent: '#8d5b48',
      'accent-2': '#774a39',
      'accent-bg': 'rgba(141,91,72,.10)',
      'accent-line': 'rgba(141,91,72,.30)',
      'accent-muted': '#efe6e0',
      'accent-on': '#fffefc',
    },
  },
}

let activeAccent: AccentId = 'lavender'

export function setAccent(id: string | null | undefined) {
  if (id && (ACCENT_IDS as readonly string[]).includes(id)) activeAccent = id as AccentId
}

export function getAccent(): AccentId {
  return activeAccent
}

/* ── semantic ────────────────────────────────────────────────────────────── */
const SEMANTIC: Record<Scheme, Record<string, string>> = {
  dark: {
    ok: '#5cc98a',
    warn: '#e8a33d',
    err: '#ff6467',
    'diff-add': 'rgba(92,201,138,.10)',
    'diff-del': 'rgba(255,100,103,.10)',
  },
  light: {
    ok: '#4d7a4a',
    warn: '#9a6f2c',
    err: '#a84a41',
    'diff-add': 'rgba(77,122,74,.10)',
    'diff-del': 'rgba(168,74,65,.10)',
  },
}

const SHAPE = { xs: '4px', sm: '6px', md: '8px', lg: '10px', xl: '14px', full: '999px' } as const

const SPACE = {
  1: '2px',
  2: '4px',
  3: '8px',
  4: '12px',
  5: '16px',
  6: '20px',
  7: '24px',
  8: '32px',
} as const

const MOTION = { micro: '150ms', state: '180ms', enter: '240ms', exit: '120ms' } as const

const EASE = {
  standard: 'cubic-bezier(.2,.7,.3,1)',
  exit: 'cubic-bezier(.3,0,.8,.15)',
} as const

const ELEV: Record<Scheme, Record<string, string>> = {
  dark: {
    1: '0 1px 2px rgb(0 0 0 / .30)',
    2: '0 6px 18px -6px rgb(0 0 0 / .55)',
    3: '0 10px 30px -8px rgb(0 0 0 / .62)',
  },
  light: {
    1: '0 1px 2px rgb(28 24 20 / .10)',
    2: '0 6px 18px -6px rgb(28 24 20 / .16)',
    3: '0 10px 30px -8px rgb(28 24 20 / .20)',
  },
}

/** Legacy M3 role names, in the order the fixture lists them. */
export const ROLE_NAMES = [
  'primary', 'onPrimary', 'primaryContainer', 'onPrimaryContainer', 'inversePrimary',
  'secondary', 'onSecondary', 'secondaryContainer', 'onSecondaryContainer',
  'tertiary', 'onTertiary', 'tertiaryContainer', 'onTertiaryContainer',
  'error', 'onError', 'errorContainer', 'onErrorContainer',
  'surface', 'onSurface', 'surfaceVariant', 'onSurfaceVariant',
  'surfaceDim', 'surfaceBright',
  'surfaceContainerLowest', 'surfaceContainerLow', 'surfaceContainer',
  'surfaceContainerHigh', 'surfaceContainerHighest',
  'outline', 'outlineVariant', 'inverseSurface', 'inverseOnSurface', 'scrim',
] as const

/** camelCase role → CSS custom property suffix. Exported: every token consumer needs the same rule. */
export function cssVarName(role: string): string {
  return role.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase())
}

/**
 * Mochi colour roles expressed in the vocabulary the existing stylesheets already use.
 * `roles` feeds `--md-sys-color-*`; `mochi` feeds the new token names. Both come from the same
 * values, so the two layers cannot drift.
 */
function schemeTokens(scheme: Scheme): { mochi: Record<string, string>; roles: Roles } {
  const s = SURFACE[scheme]
  const a = ACCENTS[activeAccent][scheme]
  const m = SEMANTIC[scheme]
  const mochi: Record<string, string> = { ...s, ...a, ...m }

  const roles: Roles = {
    primary: a.accent,
    onPrimary: a['accent-on'],
    primaryContainer: a['accent-muted'],
    onPrimaryContainer: a['accent-2'],
    inversePrimary: a['accent-2'],

    secondary: s['text-2'],
    onSecondary: s.bg,
    secondaryContainer: s['surface-3'],
    onSecondaryContainer: s.text,

    tertiary: s['text-3'],
    onTertiary: s.bg,
    tertiaryContainer: s['surface-2'],
    onTertiaryContainer: s['text-2'],

    error: m.err,
    onError: s.bg,
    errorContainer: m['diff-del'],
    onErrorContainer: m.err,

    surface: s.bg,
    onSurface: s.text,
    surfaceVariant: s['surface-3'],
    onSurfaceVariant: s['text-3'],

    surfaceDim: s['bg-sunken'],
    surfaceBright: s['surface-3'],
    surfaceContainerLowest: s['bg-sunken'],
    surfaceContainerLow: s.surface,
    surfaceContainer: s['surface-2'],
    surfaceContainerHigh: s['surface-3'],
    surfaceContainerHighest: s['surface-3'],

    outline: s['line-strong'],
    outlineVariant: s.line,

    inverseSurface: s.text,
    inverseOnSurface: s.bg,
    scrim: '#000000',

    success: m.ok,
    warning: m.warn,
    info: s['text-3'],
    running: a.accent,
    diffAddBg: m['diff-add'],
    diffDelBg: m['diff-del'],
    syntaxKeyword: a['accent-2'],
    syntaxString: m.ok,
    syntaxNumber: m.warn,
    syntaxFunction: s['text-2'],
    syntaxType: a.accent,
  }

  return { mochi, roles }
}

function block(selector: string, scheme: Scheme): string {
  const { mochi, roles } = schemeTokens(scheme)
  const lines: string[] = []

  lines.push('  /* ── Mochi tokens (authoritative) ─────────────────────────────── */')
  for (const [k, v] of Object.entries(mochi)) lines.push(`  --${k}: ${v};`)

  lines.push('  /* ── legacy M3 aliases → Mochi tokens (deprecated, do not add) ── */')
  for (const [k, v] of Object.entries(roles)) lines.push(`  --md-sys-color-${cssVarName(k)}: ${v};`)

  lines.push('  /* ── shape ────────────────────────────────────────────────────── */')
  for (const [k, v] of Object.entries(SHAPE)) lines.push(`  --md-shape-${k}: ${v};`)
  lines.push(`  --r-xs: ${SHAPE.xs}; --r-sm: ${SHAPE.sm}; --r-md: ${SHAPE.md}; --r-lg: ${SHAPE.lg}; --r-xl: ${SHAPE.xl}; --r-full: ${SHAPE.full};`)

  lines.push('  /* ── space ────────────────────────────────────────────────────── */')
  for (const [k, v] of Object.entries(SPACE)) lines.push(`  --md-space-${k}: ${v};`)

  lines.push('  /* ── elevation (popovers only) ────────────────────────────────── */')
  const elev = ELEV[scheme]
  for (const [k, v] of Object.entries(elev)) lines.push(`  --md-elev-${k}: ${v};`)
  const inset = scheme === 'dark' ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.90)'
  lines.push(`  --shadow-pop: ${elev[3]}, 0 1px 0 ${inset} inset;`)

  lines.push('  /* ── motion ───────────────────────────────────────────────────── */')
  lines.push(`  --md-motion-micro: ${MOTION.micro}; --md-motion-state: ${MOTION.state};`)
  lines.push(`  --md-motion-enter: ${MOTION.enter}; --md-motion-exit: ${MOTION.exit};`)
  lines.push(`  --md-ease-emphasized: ${EASE.standard}; --md-ease-exit: ${EASE.exit};`)
  lines.push(`  color-scheme: ${scheme};`)

  return `${selector} {\n${lines.join('\n')}\n}\n`
}

/** Full stylesheet for both schemes. Applied once at boot. */
export function emitCss(_palette?: PaletteSet): string {
  return [
    '/* generated by design/palette.ts — edit tokens there, never in the DOM */',
    block(':root, [data-scheme="light"]', 'light'),
    block('[data-scheme="dark"]', 'dark'),
  ].join('\n')
}

export function applyTokens(_palette?: PaletteSet, id = 'mochi-tokens') {
  let el = document.getElementById(id) as HTMLStyleElement | null
  if (!el) {
    el = document.createElement('style')
    el.id = id
    document.head.appendChild(el)
  }
  el.textContent = emitCss()
}

/**
 * Tonal ramp + 10-shade array, kept for the fixture page and for tooling that expects an
 * M-style ramp. The seed is the light accent, so the ramp is on-brand, and shade 6 is pinned to
 * the light primary by definition rather than by luck.
 */
export function buildPalette(seed?: string): PaletteSet {
  seed = seed ?? ACCENTS[activeAccent].light.accent
  const seedHct = Hct.fromInt(argbFromHex(seed))
  const hue = seedHct.hue
  const chroma = seedHct.chroma

  const palettes = {
    primary: TonalPalette.fromHct(seedHct),
    secondary: TonalPalette.fromHueAndChroma(hue, Math.max(10, chroma * 0.45)),
    tertiary: TonalPalette.fromHueAndChroma(hue + 40, Math.max(12, chroma * 0.55)),
    neutral: TonalPalette.fromHueAndChroma(hue, 3),
    neutralVariant: TonalPalette.fromHueAndChroma(hue, 5),
    error: TonalPalette.fromHueAndChroma(25, 28),
  }
  const tone = (p: keyof typeof palettes, t: number) => hexFromArgb(palettes[p].tone(t))

  const roleLight = schemeTokens('light').roles
  const roleDark = schemeTokens('dark').roles

  const ramp = (p: keyof typeof palettes) =>
    [98, 95, 90, 80, 70, 58, 40, 32, 24, 16].map((t) => tone(p, t))
  const primaryRamp = ramp('primary')
  primaryRamp[6] = roleLight.primary // shade 6 === light primary, by definition

  const tonesOf = (p: keyof typeof palettes) => {
    const out: Record<number, string> = {}
    for (const t of [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 98, 100]) out[t] = tone(p, t)
    return out
  }

  return {
    seed,
    roles: { light: roleLight, dark: roleDark },
    mantine: {
      primary: primaryRamp,
      secondary: ramp('secondary'),
      tertiary: ramp('tertiary'),
      error: ramp('error'),
      neutral: ramp('neutral'),
    },
    tones: {
      primary: tonesOf('primary'),
      secondary: tonesOf('secondary'),
      tertiary: tonesOf('tertiary'),
      neutral: tonesOf('neutral'),
      neutralVariant: tonesOf('neutralVariant'),
      error: tonesOf('error'),
    },
  }
}
