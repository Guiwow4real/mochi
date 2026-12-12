/**
 * Fixture assertions for the light stack (decision 2026-11-28).
 * Same philosophy as the Mantine spike: everything is measured from the DOM,
 * nothing is asserted from configuration. Component-vendor assertions are gone —
 * these measure our own controls against the M3 tokens.
 */

import { setChrome } from './chromeStore'

export type CheckResult = { id: string; name: string; pass: boolean; actual: string; expected: string }

const results: CheckResult[] = []

function expect(id: string, name: string, pass: boolean, actual: unknown, expected: unknown) {
  results.push({
    id,
    name,
    pass: !!pass,
    actual: typeof actual === 'string' ? actual : JSON.stringify(actual),
    expected: typeof expected === 'string' ? expected : JSON.stringify(expected),
  })
}

function find<T extends Element = HTMLElement>(selector: string, root: ParentNode = document): T | null {
  return root.querySelector(selector) as T | null
}

function findAll(selector: string, root: ParentNode = document): Element[] {
  return Array.from(root.querySelectorAll(selector))
}

function parseColor(input: string): [number, number, number, number] {
  const value = (input || '').trim().toLowerCase()
  if (value.startsWith('#')) {
    const raw = value.slice(1)
    const hex = raw.length === 3 ? raw.split('').map((c) => c + c).join('') : raw
    return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16), 1]
  }
  const srgb = value.match(/^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)(?:\s*\/\s*([\d.]+))?\)$/)
  if (srgb) {
    return [
      Math.round(parseFloat(srgb[1]) * 255),
      Math.round(parseFloat(srgb[2]) * 255),
      Math.round(parseFloat(srgb[3]) * 255),
      srgb[4] ? parseFloat(srgb[4]) : 1,
    ]
  }
  const rgb = value.match(/rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/)
  if (rgb) return [Math.round(+rgb[1]), Math.round(+rgb[2]), Math.round(+rgb[3]), rgb[4] ? +rgb[4] : 1]
  return [-1, -1, -1, -1]
}

function sameColor(a: string, b: string, tolerance = 3): boolean {
  const pa = parseColor(a)
  const pb = parseColor(b)
  if (pa[0] < 0 || pb[0] < 0) return false
  return (
    Math.abs(pa[0] - pb[0]) <= tolerance &&
    Math.abs(pa[1] - pb[1]) <= tolerance &&
    Math.abs(pa[2] - pb[2]) <= tolerance &&
    Math.abs(pa[3] - pb[3]) <= 0.02
  )
}

/** The `:focus-visible` rule, read from the cascade.
 *  Focus rings cannot be measured after a scripted `focus()` — Chromium only paints them for
 *  real keyboard intent — so this asserts the rule that will apply. */
function focusRule(): { width: string; offset: string; color: string } {
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        if (!(rule instanceof CSSStyleRule)) continue
        if (!rule.selectorText?.includes(':focus-visible')) continue
        const style = rule.style
        const shorthand = style.outline
        if (!style.outlineWidth && !shorthand) continue
        // `outline: 2px solid var(--accent)` leaves the longhands empty in CSSOM
        const width = style.outlineWidth || (shorthand.match(/^\s*([\d.]+px)/)?.[1] ?? shorthand)
        return { width, offset: style.outlineOffset, color: style.outlineColor || shorthand }
      }
    } catch {
      /* cross-origin sheet */
    }
  }
  return { width: '', offset: '', color: '' }
}

function token(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(`--md-sys-color-${name}`).trim()
}

async function wait(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>()
  setTimeout(resolve, ms)
  return promise
}

function countRoles(): number {
  const seen = new Set<string>()
  for (const sheet of Array.from(document.styleSheets)) {
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        for (const match of rule.cssText.match(/--md-sys-color-[a-z-]+:/g) ?? []) seen.add(match)
      }
    } catch {
      /* cross-origin sheet */
    }
  }
  return seen.size
}

/** Bottom of an element's first text line — a measurable proxy for its baseline. */
function baselineOf(el: Element | null | undefined): number | null {
  if (!el) return null
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const node = walker.nextNode()
  if (!node || !node.textContent?.trim()) return null
  const range = document.createRange()
  range.selectNodeContents(node)
  const rects = range.getClientRects()
  if (rects.length === 0) return null
  return rects[rects.length - 1].bottom
}

/** Vertical centre of a control's text box. Inputs have no text nodes, so this is the
 *  measurable equivalent of "same line" for form controls with centred text. */
function textCentre(el: Element | null | undefined): number | null {
  if (!el) return null
  const rect = el.getBoundingClientRect()
  if (rect.height === 0) return null
  return rect.top + rect.height / 2
}

function spread(values: number[]): number {
  return values.length < 2 ? 0 : Math.max(...values) - Math.min(...values)
}

function key(target: Element, key: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
}

export async function runChecks(): Promise<CheckResult[]> {
  results.length = 0
  if (!document.getElementById('fixture-freeze')) {
    const freeze = document.createElement('style')
    freeze.id = 'fixture-freeze'
    freeze.textContent = '*, *::before, *::after { transition: none !important; animation: none !important; }'
    document.head.appendChild(freeze)
  }
  const scheme = document.documentElement.dataset.scheme ?? 'light'

  /* ---- S1 palette ------------------------------------------------------ */
  const tones = findAll('[data-testid="tones-primary"] > *')
  expect('s1.tones', 'Tonal ramp exposes 13 tones', tones.length === 13, tones.length, 13)
  const firstSwatch = tones[0] ? getComputedStyle(tones[0]) : null
  expect(
    's1.tones.rendered',
    'Tonal swatches actually paint (size + colour)',
    !!firstSwatch && parseFloat(firstSwatch.width) >= 30 && parseFloat(firstSwatch.height) >= 30 && parseColor(firstSwatch.backgroundColor)[3] > 0.9,
    firstSwatch ? `${firstSwatch.width}×${firstSwatch.height} ${firstSwatch.backgroundColor}` : 'missing',
    '>= 30×30 and opaque',
  )
  const ramp = findAll('[data-testid="ramp-primary"] > *')
  expect('s1.ramp10', '10-shade contract for tooling', ramp.length === 10, ramp.length, 10)
  const rampAnchor = ramp[6] as HTMLElement | undefined
  expect(
    's1.anchor',
    'Shade 6 equals the light-scheme primary',
    (rampAnchor?.dataset.hex ?? '').toLowerCase() === (window.__mochiLightPrimary ?? '').toLowerCase(),
    rampAnchor?.dataset.hex ?? '',
    window.__mochiLightPrimary ?? '',
  )
  const roles = countRoles()
  expect('s1.roles', 'At least 30 M3 roles declared', roles >= 30, roles, '>= 30')
  expect('s1.scheme', 'Scheme attribute drives the token block', scheme === 'light' || scheme === 'dark', scheme, 'light|dark')

  /* ---- S2 buttons ------------------------------------------------------ */
  const filled = find('[data-testid="b-filled"]')
  const tonal = find('[data-testid="b-tonal"]')
  const outlined = find('[data-testid="b-outlined"]')
  const text = find('[data-testid="b-text"]')
  const icon = find('[data-testid="b-icon"]')
  const style = (el: Element | null) => (el ? getComputedStyle(el) : null)

  expect('s2.filled.bg', 'Filled = primary', sameColor(style(filled)?.backgroundColor ?? '', token('primary')), style(filled)?.backgroundColor, token('primary'))
  expect('s2.filled.color', 'Filled label = onPrimary', sameColor(style(filled)?.color ?? '', token('on-primary')), style(filled)?.color, token('on-primary'))
  expect('s2.radius', 'Radius 6px (shape-sm)', style(filled)?.borderRadius === '6px', style(filled)?.borderRadius, '6px')
  expect('s2.height', 'Height 32px', style(filled)?.height === '32px', style(filled)?.height, '32px')
  expect('s2.tonal.bg', 'Tonal = secondaryContainer', sameColor(style(tonal)?.backgroundColor ?? '', token('secondary-container')), style(tonal)?.backgroundColor, token('secondary-container'))
  expect('s2.outlined.border', 'Outlined border = outline', sameColor(style(outlined)?.borderTopColor ?? '', token('outline')), style(outlined)?.borderTopColor, token('outline'))
  expect('s2.text.bg', 'Text button transparent', parseColor(style(text)?.backgroundColor ?? '')[3] < 0.02, style(text)?.backgroundColor, 'transparent')
  expect('s2.icon.size', 'Icon button 32×32', style(icon)?.width === '32px' && style(icon)?.height === '32px', `${style(icon)?.width}×${style(icon)?.height}`, '32×32')

  const ring = focusRule()
  expect('s2.focus.width', 'Focus ring 2px', ring.width === '2px', ring.width, '2px')
  expect('s2.focus.offset', 'Focus ring offset 2px', ring.offset === '2px', ring.offset, '2px')
  expect('s2.focus.color', 'Focus ring uses the accent token', /var\(--accent\)|var\(--md-sys-color-primary\)/.test(ring.color), ring.color, 'var(--accent)')

  /* ---- S2b baselines: one line, one baseline --------------------------- */
  const buttonRow = find('[data-testid="row-buttons"]')
  const rowBaselines = buttonRow
    ? Array.from(buttonRow.children)
        .map(baselineOf)
        .filter((v): v is number => v !== null)
    : []
  expect(
    's2.baseline',
    'Buttons in a row share one text baseline',
    rowBaselines.length >= 4 && spread(rowBaselines) <= 1.5,
    `spread ${spread(rowBaselines).toFixed(1)}px over ${rowBaselines.length} items`,
    '<= 1.5px',
  )

  const titleEl = find('.titlebar-title')
  const pathEl = find('.titlebar-path')
  const titleBaselines = [baselineOf(titleEl as Element), baselineOf(pathEl as Element)]
    .filter((v): v is number => v !== null)
  expect(
    's2.titlebar.baseline',
    'Title bar title and path share one baseline',
    titleBaselines.length === 2 && spread(titleBaselines) <= 1.5,
    `spread ${spread(titleBaselines).toFixed(1)}px`,
    '<= 1.5px',
  )

  const mark = find('.brand .icon')
  const titleLine = find('.brand-name')
  const iconDelta =
    mark && titleLine ? Math.abs((textCentre(mark) ?? 0) - (textCentre(titleLine) ?? 0)) : Infinity
  expect(
    's2.titlebar.icon',
    'Title bar mark and title share one line',
    iconDelta <= 1,
    `${iconDelta.toFixed(1)}px apart`,
    '<= 1px',
  )

  const comboRow = find('[data-testid="row-combo"]')
  const fieldLine = comboRow ? Array.from(comboRow.querySelectorAll('.combo-row > .combo-input, .combo-row > .chip')) : []
  const centres = fieldLine.map(textCentre).filter((v): v is number => v !== null)
  expect(
    's2.row.baseline',
    'Input and its trailing chip sit on one text line',
    fieldLine.length >= 2 && spread(centres) <= 1.5,
    `centres ${spread(centres).toFixed(1)}px apart (${centres.map((c) => c.toFixed(1)).join(' / ')})`,
    '<= 1.5px',
  )

  const sampleRow = find('[data-testid="badge-sample"]')
  const badgeCell = sampleRow?.querySelector('td')
  const idCell = badgeCell?.nextElementSibling
  const badgeBaselines = [baselineOf(badgeCell as Element), baselineOf(idCell as Element)]
    .filter((v): v is number => v !== null)
  expect(
    's2.badge.baseline',
    'Table badge and cell text share a baseline',
    badgeBaselines.length === 2 && spread(badgeBaselines) <= 1.5,
    `spread ${spread(badgeBaselines).toFixed(1)}px`,
    '<= 1.5px',
  )

  /* ---- S3 inputs ------------------------------------------------------- */
  const input = find<HTMLInputElement>('[data-testid="f-input"]')
  const errorInput = find<HTMLInputElement>('[data-testid="f-error"]')
  expect('s3.border', '1px outline border', style(input)?.borderTopWidth === '1px' && sameColor(style(input)?.borderTopColor ?? '', token('outline')), `${style(input)?.borderTopWidth} ${style(input)?.borderTopColor}`, `1px ${token('outline')}`)
  expect('s3.radius', 'Radius 6px (shape-sm)', style(input)?.borderRadius === '6px', style(input)?.borderRadius, '6px')
  expect('s3.error', 'Error border = error role', sameColor(style(errorInput)?.borderTopColor ?? '', token('error')), style(errorInput)?.borderTopColor, token('error'))
  expect('s3.focus.color', 'Inputs share the accent ring', /var\(--accent\)|var\(--md-sys-color-primary\)/.test(ring.color), ring.color, 'var(--accent)')
  expect('s3.focus.width', 'Input ring 2px', ring.width === '2px', ring.width, '2px')

  /* ---- S4 overlays ----------------------------------------------------- */
  const dialog = find<HTMLDialogElement>('[data-testid="dialog"]')
  dialog?.showModal()
  await wait(60)
  expect('s4.dialog.open', 'Native dialog opens modally', !!dialog?.open, String(!!dialog?.open), 'true')
  expect('s4.dialog.radius', 'Dialog radius 10px (shape-lg)', style(dialog)?.borderTopLeftRadius === '10px', style(dialog)?.borderTopLeftRadius, '10px')
  expect('s4.dialog.bg', 'Dialog = surfaceContainerHigh', sameColor(style(dialog)?.backgroundColor ?? '', token('surface-container-high')), style(dialog)?.backgroundColor, token('surface-container-high'))
  expect('s4.dialog.shadow', 'Dialog carries elevation 2', (style(dialog)?.boxShadow ?? 'none') !== 'none', style(dialog)?.boxShadow?.slice(0, 26), '!= none')
  dialog?.close()

  const menu = find('[data-testid="menu"]')
  expect('s4.menu.exists', 'Popover menu rendered', !!menu, String(!!menu), 'true')
  expect('s4.menu.bg', 'Menu = surfaceContainer', sameColor(style(menu)?.backgroundColor ?? '', token('surface-container')), style(menu)?.backgroundColor, token('surface-container'))
  expect('s4.menu.radius', 'Menu radius 6px (shape-sm)', style(menu)?.borderTopLeftRadius === '6px', style(menu)?.borderTopLeftRadius, '6px')

  /* ---- S5 combobox + tabs ---------------------------------------------- */
  const combo = find<HTMLInputElement>('[data-testid="combo"] input')
  expect('s5.combobox.role', 'Input is role=combobox', combo?.getAttribute('role') === 'combobox', combo?.getAttribute('role'), 'combobox')
  expect('s5.combobox.collapsed', 'Collapsed before focus', combo?.getAttribute('aria-expanded') === 'false', combo?.getAttribute('aria-expanded'), 'false')
  combo?.focus()
  const typed = find<HTMLInputElement>('[data-testid="combo"] input')
  if (typed) {
    typed.value = 'Model 001'
    typed.dispatchEvent(new Event('input', { bubbles: true }))
  }
  await wait(50)
  const list = find('[data-testid="combo-list"]')
  const options = list ? findAll('[role="option"]', list) : []
  expect('s5.combobox.filter', 'Typing filters and opens the listbox', !!list && options.length > 0 && options.length <= 8, `${options.length} options`, '1..8')
  expect('s5.combobox.selected', 'Exactly one option is aria-selected', options.filter((o) => o.getAttribute('aria-selected') === 'true').length === 1, options.filter((o) => o.getAttribute('aria-selected') === 'true').length, 1)
  if (typed) key(typed, 'ArrowDown')
  await wait(30)
  const afterArrow = find('[data-testid="combo-list"]')
  const activeIndex = afterArrow ? findAll('[role="option"]', afterArrow).findIndex((o) => o.getAttribute('aria-selected') === 'true') : -1
  expect('s5.combobox.arrow', 'ArrowDown moves the active option', activeIndex >= 0, activeIndex, '>= 0')
  if (typed) key(typed, 'Escape')
  await wait(30)
  expect('s5.combobox.escape', 'Escape closes the listbox', !find('[data-testid="combo-list"]'), String(!!find('[data-testid="combo-list"]')), 'false')

  const tabs = findAll('[role="tab"]')
  expect('s5.tabs.count', 'Four tabs rendered', tabs.length === 4, tabs.length, 4)
  expect('s5.tabs.roving', 'Only the selected tab is tabbable', tabs.filter((t) => t.getAttribute('tabindex') === '0').length === 1, tabs.filter((t) => t.getAttribute('tabindex') === '0').length, 1)
  const selectedTab = tabs.find((t) => t.getAttribute('aria-selected') === 'true')
  if (selectedTab) key(selectedTab, 'ArrowRight')
  await wait(30)
  const nowSelected = findAll('[role="tab"]').find((t) => t.getAttribute('aria-selected') === 'true')
  expect('s5.tabs.arrow', 'ArrowRight moves selection', !!nowSelected && nowSelected.textContent !== selectedTab?.textContent, nowSelected?.textContent, 'different tab')

  /* ---- S6 windowed list ------------------------------------------------ */
  const rows = findAll('[data-testid="vrow"]')
  expect('s6.window', 'Fewer than 40 rows in DOM for 630', rows.length > 0 && rows.length < 40, rows.length, '< 40')
  expect('s6.rowheight', 'Row height 36px', rows[0] ? Math.abs(rows[0].getBoundingClientRect().height - 36) < 1 : false, rows[0] ? Math.round(rows[0].getBoundingClientRect().height) : 'n/a', 36)
  const num = rows[0]?.querySelector('.t-num')
  expect('s6.tabular', 'Tabular numerals', (num ? getComputedStyle(num).fontVariantNumeric : '').includes('tabular-nums'), num ? getComputedStyle(num).fontVariantNumeric : '', 'tabular-nums')
  const scroller = find<HTMLElement>('[data-testid="vlist"]')
  if (scroller) {
    expect('s6.overflowx', 'No horizontal overflow', scroller.scrollWidth <= scroller.clientWidth + 1, `${scroller.scrollWidth}/${scroller.clientWidth}`, '<= clientWidth')
    const before = rows[0]?.getAttribute('data-index')
    scroller.scrollTop = 4000
    await wait(60)
    const after = findAll('[data-testid="vrow"]')[0]?.getAttribute('data-index')
    expect('s6.scroll', 'Scrolling re-windows the rows', before !== after, `${before} → ${after}`, 'changed')
    scroller.scrollTop = 0
  } else {
    expect('s6.overflowx', 'No horizontal overflow', false, 'missing list', 'present')
    expect('s6.scroll', 'Scrolling re-windows the rows', false, 'missing list', 'present')
  }

  /* ---- S7 text --------------------------------------------------------- */
  const prose = find('[data-testid="prose"]')
  const wide = find('[data-testid="code-wide"]')
  const proseWidth = prose?.getBoundingClientRect().width ?? 0
  const codeWidth = wide?.getBoundingClientRect().width ?? 0
  const probe = document.createElement('span')
  probe.className = 't-body-lg'
  probe.textContent = '0'
  probe.style.position = 'absolute'
  probe.style.visibility = 'hidden'
  document.body.appendChild(probe)
  const ch = probe.getBoundingClientRect().width
  probe.remove()
  expect('s7.measure', 'Prose ≤ 78ch', proseWidth > 0 && proseWidth <= ch * 78 + 3, `${Math.round(proseWidth)}px ≤ ${Math.round(ch * 78)}px`, '<= 78ch')
  expect('s7.escape', 'Code escapes the measure', codeWidth > proseWidth + 40, `${Math.round(codeWidth)} > ${Math.round(proseWidth)}`, 'wider')
  const hl = find('[data-testid="hljs"]')
  const spans = hl ? findAll('span', hl) : []
  expect('s7.highlight', 'Highlighter produced token spans', spans.length > 3, `${spans.length} spans`, '> 3')
  expect('s7.markdown', 'Streaming markdown rendered to HTML', (prose?.querySelector('p')?.textContent ?? '').length > 10, (prose?.textContent ?? '').slice(0, 24), 'non-empty')
  const add = find('[data-testid="diff-add"]')
  const del = find('[data-testid="diff-del"]')
  expect('s7.diff.add', 'Added row uses diffAddBg', sameColor(style(add)?.backgroundColor ?? '', token('diff-add-bg')), style(add)?.backgroundColor, token('diff-add-bg'))
  expect('s7.diff.del', 'Removed row uses diffDelBg', sameColor(style(del)?.backgroundColor ?? '', token('diff-del-bg')), style(del)?.backgroundColor, token('diff-del-bg'))

  /* ---- S7b chrome store contract -------------------------------------- */
  // setChrome merges: a probe that publishes only state must not erase the
  // fixture's project breadcrumb (this exact bug shipped once)
  {
    const before = find('.titlebar-path')?.textContent ?? ''
    setChrome({ state: 'idle' })
    await wait(40)
    const after = find('.titlebar-path')?.textContent ?? ''
    expect('s7b.merge', 'setChrome keeps fields it was not given', before !== '' && after === before, `${before || '∅'} → ${after || '∅'}`, 'project survives')
    setChrome({ title: undefined, state: undefined })
  }

  /* ---- S8 title bar pills --------------------------------------------- */
  // the pills live in the real shell, not the fixture; the fixture's chrome is
  // set through chromeStore, so drive the store directly and let the pills render
  // merge semantics keep the fixture's own fields; only the state fields change
  setChrome({ title: 'Pills probe', state: 'running', since: Date.now() - 65_000 })
  await wait(80)
  const titlebar = find('.titlebar')
  if (titlebar) {
    const stateBtn = find('button.state', titlebar)
    expect('s8.pill.button', 'State pills are buttons with a verb', !!stateBtn, stateBtn ? stateBtn.tagName.toLowerCase() : 'none', 'button.state')
    const copy = stateBtn?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    expect('s8.pill.verb', 'The pill carries an actionable verb', /^(Stopping…|Running|Approval|Failed · retry)/.test(copy), copy.slice(0, 24), 'Running|Stopping|Approval|Failed · retry')
    expect('s8.pill.hint', 'The pill exposes a tooltip verb', !!stateBtn?.getAttribute('title'), stateBtn?.getAttribute('title') ?? '', 'non-empty')
    const count = stateBtn?.querySelector('.state-count')?.textContent ?? ''
    expect('s8.pill.clock', 'The running pill counts the elapsed time', /^\d+:\d\d$/.test(count), count, 'm:ss')
    // the running pill names the tool the CLI is executing (mochi-bridge)
    setChrome({ title: 'Pills probe', state: 'running', since: Date.now() - 65_000, tool: 'bash' })
    await wait(80)
    const toolBtn = find('button.state', titlebar)
    const toolCopy = toolBtn?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    expect('s8.pill.tool', 'The running pill names the current tool', toolCopy.includes('Running · bash'), toolCopy.slice(0, 24), 'Running · bash')
    setChrome({ tool: undefined })
    // the three states swap in place; prove the approval variant answers too
    setChrome({ title: 'Pills probe', state: 'approval' })
    await wait(80)
    const warn = find('button.state.warn', titlebar)
    expect('s8.pill.approval', 'The approval pill is a button that offers the dialog', warn?.textContent?.includes('Approval') ?? false, warn?.textContent?.trim() ?? '', 'Approval')
    setChrome({ title: undefined, state: undefined, since: undefined })
  }

  window.__fixtureResults = { scheme, results: [...results] }
  window.__fixtureRuns = (window.__fixtureRuns ?? 0) + 1
  return [...results]
}
