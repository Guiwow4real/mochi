/**
 * Screenshot one app route after an optional in-page script.
 * usage: node scripts/shot.mjs <route> <out.png> [js] [width] [height]
 */
import { spawn } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromePath } from './chrome.mjs'

const [, , route = '#/', out = 'spike-artifacts/shot.png', script = '', w = '1440', h = '900'] =
  process.argv
const PORT = 9361
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const chrome = spawn(chromePath(), [
  '--headless=new',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${join(tmpdir(), 'chrome-shot')}`,
  '--no-first-run',
  '--hide-scrollbars',
  `--window-size=${w},${h}`,
  'about:blank',
])

async function target() {
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json()
      const page = list.find((t) => t.type === 'page')
      if (page) return page.webSocketDebuggerUrl
    } catch {}
    await sleep(250)
  }
  throw new Error('no CDP page')
}

const ws = new WebSocket(await target())
await new Promise((res, rej) => {
  ws.addEventListener('open', res)
  ws.addEventListener('error', rej)
})
let seq = 0
const pageErrors = []
const pending = new Map()
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data)
  if (msg.method === 'Runtime.exceptionThrown') {
    pageErrors.push(msg.params?.exceptionDetails?.exception?.description ?? 'exception')
  }
  if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
    pageErrors.push(msg.params.args?.map((arg) => arg.value ?? arg.description).join(' ') ?? 'console error')
  }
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
await call('Emulation.setDeviceMetricsOverride', {
  width: Number(w),
  height: Number(h),
  deviceScaleFactor: 1,
  mobile: false,
})
await call('Page.navigate', { url: `http://localhost:5199/${route}` })
await sleep(1800)
if (pageErrors.length) console.log(pageErrors.join('\n'))
if (script) {
  const result = await call('Runtime.evaluate', { expression: script, awaitPromise: true })
  if (result?.result?.value) console.log(JSON.stringify(result.result.value))
  await sleep(900)
}
const shot = await call('Page.captureScreenshot', { format: 'png' })
await writeFile(out, Buffer.from(shot.data, 'base64'))
console.log(out)
if (pageErrors.length) console.log(pageErrors.join('\n'))
ws.close()
chrome.kill()
process.exit(0)
