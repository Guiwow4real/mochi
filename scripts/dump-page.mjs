/**
 * Dumps the text of a route and, optionally, runs a small script in it.
 * usage: node dump-page.mjs <url> [js-expression]
 */
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromePath } from './chrome.mjs'

const CHROME = chromePath()
const URL = process.argv[2] ?? 'http://localhost:5199/#/'
const EXTRA = process.argv[3] ?? 'null'
const PORT = 9353
const WIDTH = Number(process.env.WIDTH ?? 1440)
const HEIGHT = Number(process.env.HEIGHT ?? 900)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'chrome-dump')}`,
  '--no-first-run',
  `--window-size=${WIDTH},${HEIGHT}`,
  'about:blank',
])

async function target() {
  for (let i = 0; i < 40; i += 1) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page?.webSocketDebuggerUrl) return page.webSocketDebuggerUrl
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }
  throw new Error('no target')
}

const ws = new WebSocket(await target())
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', () => rej(new Error('ws')), { once: true })
})

let seq = 0
const pending = new Map()
ws.addEventListener('message', (event) => {
  const msg = JSON.parse(event.data)
  if (msg.id && pending.has(msg.id)) {
    const { resolve, reject } = pending.get(msg.id)
    pending.delete(msg.id)
    msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
  }
})
const call = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const id = ++seq
    pending.set(id, { resolve, reject })
    ws.send(JSON.stringify({ id, method, params }))
  })

await call('Page.enable')
await call('Runtime.enable')
await call('Page.addScriptToEvaluateOnNewDocument', {
  source: `window.__errors = []; window.addEventListener('error', (e) => window.__errors.push(String(e.message || e.error))); window.addEventListener('unhandledrejection', (e) => window.__errors.push(String(e.reason)));`,
})
await call('Page.navigate', { url: URL })
await sleep(2000)

const out = await call('Runtime.evaluate', {
  expression: `(async () => {
    const extra = await (${EXTRA});
    const box = (sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x) }
    }
    return {
      layout: {
        viewport: [window.innerWidth, window.innerHeight],
        overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        sidebar: box('.sidebar'),
        titlebar: box('.titlebar'),
        canvas: box('.canvas'),
        composer: box('.composer'),
        start: box('.start'),
      },
      fontOk: document.fonts.check('13px "IBM Plex Sans"') && document.fonts.check('12px "JetBrains Mono"'),
      errors: window.__errors ?? [],
      text: document.body.innerText.slice(0, 1400),
      accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
      scheme: document.documentElement.dataset.scheme,
      extra,
    }
  })()`,
  awaitPromise: true,
  returnByValue: true,
})
console.log(JSON.stringify(out.result.value, null, 1))
ws.close()
chrome.kill()