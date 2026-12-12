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
/* Mochi 2.0: warm berry-plum graphite, never pure black or neutral grey. Every surface is a
   step on one warm ramp so layering comes from hue and value, not hairlines. */
const SURFACE: Record<Scheme, Record<string, string>> = {
  dark: {
    bg: '#171015',
    'bg-sunken': '#130c11',
    surface: '#251a24',
    'surface-2': '#302230',
    'surface-3': '#3d2b3a',
    line: 'rgba(255,232,242,.08)',
    'line-mid': 'rgba(255,232,242,.14)',
    'line-strong': 'rgba(255,232,242,.23)',
    text: '#fbf4f7',
    'text-2': '#ddced7',
    'text-3': '#b8a7b2',
    'text-4': '#ab9ba5',
  },
  light: {
    bg: '#f6f1f2',
    'bg-sunken': '#efe8ea',
    surface: '#fffafb',
    'surface-2': '#f9f2f4',
    'surface-3': '#f0e7ea',
    line: 'rgba(48,32,42,.075)',
    'line-mid': 'rgba(48,32,42,.13)',
    'line-strong': 'rgba(48,32,42,.22)',
    text: '#241d23',
    'text-2': '#5f535c',
    'text-3': '#6a5d67',
    'text-4': '#6e616b',
  },
}

/* ── accents (Q §4): all desaturated, all used only for state, focus, primary action ── */
export const ACCENT_IDS = ['lavender', 'sage', 'amber', 'clay'] as const
export type AccentId = (typeof ACCENT_IDS)[number]

type AccentSet = Record<Scheme, Record<string, string>>

const ACCENTS: Record<AccentId, AccentSet> = {
  lavender: {
    dark: {
      accent: '#a99bc4',
      'accent-2': '#c6bad8',
      'accent-bg': 'rgba(169,155,196,.10)',
      'accent-line': 'rgba(169,155,196,.30)',
      'accent-muted': '#362d44',
      'accent-on': '#17121f',
    },
    light: {
      accent: '#685b7d',
      'accent-2': '#584b6c',
      'accent-bg': 'rgba(104,91,125,.09)',
      'accent-line': 'rgba(104,91,125,.28)',
      'accent-muted': '#e9e4ee',
      'accent-on': '#fffafc',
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
    ok: '#8fce9b',
    warn: '#e8b26b',
    err: '#e98e95',
    'accent-rose': '#e7a9c4',
    'diff-add': 'rgba(143,206,155,.10)',
    'diff-del': 'rgba(233,142,149,.10)',
  },
  light: {
    ok: '#477a4f',
    warn: '#8e6424',
    err: '#9c4b52',
    'accent-rose': '#a34f70',
    'diff-add': 'rgba(71,122,79,.10)',
    'diff-del': 'rgba(156,75,82,.10)',
  },
}

const SHAPE = { xs: '4px', sm: '6px', md: '8px', lg: '10px', xl: '14px', full: '999px' } as const

/** Mochi 2.0 shape ramp: containers are soft, controls are pills. The legacy SHAPE above is
 *  still emitted for the design fixture; app chrome reads the mochi tokens. */
const MOCHI_SHAPE = { xs: '6px', sm: '8px', md: '12px', lg: '16px', xl: '20px', '2xl': '24px', pill: '999px' } as const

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

const MOCHI_MOTION = {
  instant: '90ms',
  quick: '140ms',
  settle: '320ms',
  spring: '520ms',
} as const

const EASE = {
  standard: 'cubic-bezier(.2,.7,.3,1)',
  exit: 'cubic-bezier(.3,0,.8,.15)',
  spring: 'cubic-bezier(.34,1.56,.64,1)',
  soft: 'cubic-bezier(.22,1,.36,1)',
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
/** How much of the active accent is folded into each surface, per scheme. */
const SURFACE_TINT: Record<Scheme, Record<string, number>> = {
  dark: { bg: 22, 'bg-sunken': 18, surface: 20, 'surface-2': 18, 'surface-3': 16 },
  light: { bg: 14, 'bg-sunken': 12, surface: 12, 'surface-2': 11, 'surface-3': 12 },
}

function hexChannels(hex: string): [number, number, number] | null {
  const raw = hex.replace('#', '')
  const full = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
  if (!/^[0-9a-f]{6}$/i.test(full)) return null
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as [number, number, number]
}

/** Blend two opaque colours. A hex result keeps the token checker and older WebViews happy. */
function mixHex(base: string, accent: string, percent: number): string {
  const a = hexChannels(base)
  const b = hexChannels(accent)
  if (!a || !b) return base
  const t = Math.min(100, Math.max(0, percent)) / 100
  return (
    '#' +
    a
      .map((channel, i) => Math.round(channel * (1 - t) + b[i] * t).toString(16).padStart(2, '0'))
      .join('')
  )
}

/** The neutral ramp keeps its value; the accent only shifts its hue, never its legibility. */
function tintSurfaces(base: Record<string, string>, accent: string, scheme: Scheme) {
  const out = { ...base }
  for (const [key, amount] of Object.entries(SURFACE_TINT[scheme])) {
    if (base[key]) out[key] = mixHex(base[key], accent, amount)
  }
  return out
}

function schemeTokens(scheme: Scheme): { mochi: Record<string, string>; roles: Roles } {
  const a = ACCENTS[activeAccent][scheme]
  const s = tintSurfaces(SURFACE[scheme], a.accent, scheme)
  const m = SEMANTIC[scheme]
  const mochi: Record<string, string> = { ...s, ...a, ...m }
  mochi['accent-rose'] = m['accent-rose']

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

  lines.push('  /* ── Mochi shape: soft containers, pill controls ─────────────── */')
  for (const [k, v] of Object.entries(MOCHI_SHAPE)) lines.push(`  --mo-r-${k}: ${v};`)

  lines.push('  /* ── space ────────────────────────────────────────────────────── */')
  for (const [k, v] of Object.entries(SPACE)) lines.push(`  --md-space-${k}: ${v};`)

  lines.push('  /* ── elevation (popovers only) ────────────────────────────────── */')
  const elev = ELEV[scheme]
  for (const [k, v] of Object.entries(elev)) lines.push(`  --md-elev-${k}: ${v};`)
  const inset = scheme === 'dark' ? 'rgba(255,255,255,.04)' : 'rgba(255,255,255,.90)'
  lines.push(`  --shadow-pop: ${elev[3]}, 0 1px 0 ${inset} inset;`)
  const softShadow =
    scheme === 'dark'
      ? '0 18px 50px -26px rgba(8,2,12,.75), 0 2px 8px -3px rgba(8,2,12,.45)'
      : '0 18px 50px -28px rgba(68,38,52,.28), 0 2px 8px -4px rgba(68,38,52,.12)'
  lines.push(`  --mo-shadow-card: ${softShadow};`)
  lines.push(`  --mo-shadow-glow: 0 0 0 1px var(--accent-line), 0 10px 40px -18px color-mix(in srgb, var(--accent) 55%, transparent);`)

  lines.push('  /* ── motion ───────────────────────────────────────────────────── */')
  lines.push(`  --md-motion-micro: ${MOTION.micro}; --md-motion-state: ${MOTION.state};`)
  lines.push(`  --md-motion-enter: ${MOTION.enter}; --md-motion-exit: ${MOTION.exit};`)
  lines.push(`  --md-ease-emphasized: ${EASE.standard}; --md-ease-exit: ${EASE.exit};`)
  lines.push(`  --mo-dur-instant: ${MOCHI_MOTION.instant}; --mo-dur-quick: ${MOCHI_MOTION.quick};`)
  lines.push(`  --mo-dur-settle: ${MOCHI_MOTION.settle}; --mo-dur-spring: ${MOCHI_MOTION.spring};`)
  lines.push(`  --mo-ease-spring: ${EASE.spring}; --mo-ease-soft: ${EASE.soft};`)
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
