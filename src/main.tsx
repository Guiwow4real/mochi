import { render } from 'preact'
import './design/fonts.css'
import './design/tokens.css'
import './design/controls.css'
import './design/chrome.css'
import './design/workspace.css'
import './design/settings.css'
import './design/extensions.css'
import './design/fx.css'

import { Shell } from './app/Shell'
import { Workspace } from './app/Workspace'
import { Settings } from './app/Settings'
import { Extensions } from './app/Extensions'
import { applyTokens, buildPalette, setAccent } from './design/palette'
import { readSetting } from './app/memory'
import { initFx } from './app/fx'
import { mark, watchLongTasks } from './app/diag'
import { preloadHljs } from './app/hljs'

/**
 * Tokens are a boot concern, not a screen concern: every route needs them, and a screen that
 * forgets to apply them renders without colour (this was a real defect).
 */
// appearance is a stored preference (Settings), not a build-time constant
setAccent(readSetting('accent'))
applyTokens(buildPalette())
initFx()
if (!document.documentElement.dataset.scheme) {
  const mode = readSetting('theme')
  const prefersDark = window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false
  document.documentElement.dataset.scheme =
    mode === 'light' || mode === 'dark' ? mode : prefersDark ? 'dark' : 'light'
}
import { getCurrentWindow } from '@tauri-apps/api/window'

const root = document.getElementById('root')
if (!root) throw new Error('#root missing')

/** Bumped by "New session" so pressing it on the start page still rebuilds it. */
let routeEpoch = 0

/** Chat is the product; settings and the design fixture are separate pages. */
function Routed() {
  const page = location.hash.startsWith('#/settings') ? (
    <Settings />
  ) : location.hash.startsWith('#/extensions') ? (
    <Extensions />
  ) : (
    <Workspace />
  )
  // one wrapper, one key: every route swap enters through the same short motion, and
  // `routeEpoch` makes `/` a fresh target when "New session" is pressed again
  return (
    <div class="route-page" key={`${location.hash}#${routeEpoch}`}>
      {page}
    </div>
  )
}

/**
 * Route changes render immediately.
 *
 * This used to run inside `document.startViewTransition` to morph the composer between the start
 * page and a thread. On WebView2 a transition that starts while the window is not painting can
 * leave its snapshot on screen — the app looks dimmed and stops responding until the next input
 * event. Continuity is not worth a frozen window.
 */
async function renderRoute() {
  mark('route', { hash: location.hash, visibility: document.visibilityState })
  if (import.meta.env.DEV && location.hash.startsWith('#/fixture')) {
    const { App } = await import('./app/App')
    render(<Shell>{<App />}</Shell>, root)
    return
  }
  render(<Shell>{<Routed />}</Shell>, root)
  mark('route-painted', { hash: location.hash })
  const boot = document.getElementById('boot')
  if (boot) {
    boot.classList.add('done')
    window.setTimeout(() => boot.remove(), 180)
  }
}

watchLongTasks()
// the syntax grammars are a third of the bundle and no first paint needs them: warm them on
// idle so opening a session or a file never waits on a fetch
preloadHljs()
void renderRoute()
window.addEventListener('hashchange', () => void renderRoute())
// "New session" from the sidebar, Ctrl N or the palette: same launch screen, fresh even
// when the app is already showing it
window.addEventListener('mochi:new-session', () => {
  routeEpoch += 1
  void renderRoute()
})

// Paint instrumentation, off by default: it rewrites the window title, which is visible in
// the taskbar. Build with VITE_PAINT_TITLE=1 (or `?measure` in dev) to enable measurement.
const MEASURE = import.meta.env.VITE_PAINT_TITLE === '1' || location.search.includes('measure')
if (MEASURE) {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const stamp = `ready ${Math.round(performance.now())}`
      document.title = stamp
      if ('__TAURI_INTERNALS__' in window) getCurrentWindow().setTitle(stamp).catch(() => {})
    }),
  )
}
