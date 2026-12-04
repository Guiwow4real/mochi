/**
 * Drives the sidebar in a real browser and prints what each click changed.
 * usage: node scripts/debug-sidebar.mjs [url]
 */
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromePath } from './chrome.mjs'

const CHROME = chromePath()
const URL = process.argv[2] ?? 'http://localhost:5199/#/'
const PORT = 9357
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'chrome-sidebar')}`,
  '--no-first-run',
  '--window-size=1440,900',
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

const evaluate = async (expression) => {
  const out = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (out.exceptionDetails) throw new Error(JSON.stringify(out.exceptionDetails).slice(0, 300))
  return out.result.value
}

await call('Page.enable')
await call('Runtime.enable')
await call('Page.navigate', { url: URL })
await sleep(2200)

const snapshot = `(() => ({
  projects: document.querySelectorAll('.srow.project').length,
  sessions: document.querySelectorAll('.srow.child').length,
  days: document.querySelectorAll('.srow.day').length,
  showAll: [...document.querySelectorAll('.srow.more')].map(b => b.textContent.trim()),
  twists: [...document.querySelectorAll('.srow.project .twist')].slice(0, 2).map(b => b.getAttribute('aria-label')),
  stored: localStorage.getItem('mochi.collapsed-projects'),
}))()`

console.log('initial      ', JSON.stringify(await evaluate(snapshot)))

await evaluate(`(() => { document.querySelector('.srow.project .twist')?.click(); return true })()`)
await sleep(300)
console.log('after twist  ', JSON.stringify(await evaluate(snapshot)))

await evaluate(`(() => { document.querySelector('.srow.project .twist')?.click(); return true })()`)
await sleep(300)
console.log('twist again  ', JSON.stringify(await evaluate(snapshot)))

await evaluate(`(() => { document.querySelector('.srow.more')?.click(); return true })()`)
await sleep(300)
console.log('after showAll', JSON.stringify(await evaluate(snapshot)))

await evaluate(`(() => { document.querySelector('.srow.more')?.click(); return true })()`)
await sleep(300)
console.log('showAll again', JSON.stringify(await evaluate(snapshot)))

ws.close()
chrome.kill()