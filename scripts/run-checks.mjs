/**
 * Runs the fixture assertions in headless Chromium and prints the verdict plus failures.
 *
 *   npm run dev          (in another shell)
 *   npm run checks       (add --url to point elsewhere, CHROME_PATH to pick a browser)
 *
 * Exit code is 1 when anything fails, so this can gate a build.
 */
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromePath } from './chrome.mjs'

const CHROME = chromePath()
const URL = process.argv[2] ?? 'http://localhost:5199/#/fixture'
const PORT = 9351
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn(CHROME, [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'chrome-checks')}`,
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
  throw new Error('no debug target')
}

const ws = new WebSocket(await target())
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true })
  ws.addEventListener('error', () => rej(new Error('ws error')), { once: true })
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
await call('Page.navigate', { url: URL })
await sleep(2200)

// re-run once so the measurement sees the final layout
const expression = `(async () => {
  const rerun = document.querySelector('[data-testid="rerun"]')
  if (rerun) rerun.click()
  await new Promise((r) => setTimeout(r, 900))
  const verdict = document.querySelector('[data-testid="verdict"]')?.textContent?.trim() ?? 'none'
  const rows = [...document.querySelectorAll('[data-testid="results"] tbody tr')]
  const fails = rows
    .filter((tr) => tr.querySelector('.badge')?.textContent !== 'PASS')
    .map((tr) => [...tr.children].map((td) => td.textContent.trim()).join(' | '))
  return { verdict, total: rows.length, fails }
})()`

const out = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
const value = out.result.value ?? { verdict: 'no result', total: 0, fails: [] }
console.log(JSON.stringify(value, null, 1))

ws.close()
chrome.kill()
process.exit(value.fails?.length ? 1 : 0)