/**
 * Headless verification for the Preact fixture (/__tokens).
 * Loads the built app, runs the in-page assertions in both schemes, writes artifacts.
 *
 *   node scripts/fixture-run.mjs [url]
 */
import { spawn } from 'node:child_process'
import { chromePath } from './chrome.mjs'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const URL_BASE = process.argv[2] ?? 'http://127.0.0.1:5199/#/fixture'
const PORT = 9336
const CHROME = chromePath()
const OUT = new URL('../spike-artifacts', import.meta.url).pathname
const PROFILE = join(tmpdir(), `mochi-fixture-${Date.now()}`)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForCdp() {
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) return
    } catch {}
    await sleep(250)
  }
  throw new Error('CDP never came up')
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  const pending = new Map()
  let seq = 0
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result)
    }
  })
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', () => resolve())
    ws.addEventListener('error', () => reject(new Error('ws error')))
  })
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      pending.set(++seq, { resolve, reject })
      ws.send(JSON.stringify({ id: seq, method, params }))
    })
  return { ready, send }
}

async function main() {
  await mkdir(OUT, { recursive: true })

  const chrome = spawn(
    CHROME,
    ['--headless=new', `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`,
     '--no-first-run', '--disable-gpu', '--hide-scrollbars', '--force-device-scale-factor=1',
     '--window-size=1440,1400', 'about:blank'],
    { stdio: 'ignore' },
  )

  try {
    await waitForCdp()
    const page = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(URL_BASE)}`, { method: 'PUT' }).then((r) => r.json())
    const cdp = connect(page.webSocketDebuggerUrl)
    await cdp.ready
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1400, deviceScaleFactor: 1, mobile: false })

    const evaluate = async (expression, awaitPromise = true) => {
      for (let attempt = 0; attempt < 40; attempt++) {
        try {
          const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true, userGesture: true })
          if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'evaluate failed')
          return res.result.value
        } catch (error) {
          if (!String(error.message).includes('Execution context was destroyed')) throw error
          await sleep(250)
        }
      }
      throw new Error('evaluate stuck')
    }

    for (let i = 0; i < 80; i++) {
      const state = await evaluate('document.readyState', false).catch(() => '')
      if (state === 'complete') break
      await sleep(200)
    }
    await evaluate(
      `new Promise((resolve) => {
         const t = setInterval(() => { if ((window.__fixtureRuns ?? 0) >= 1) { clearInterval(t); resolve(true) } }, 100)
         setTimeout(() => { clearInterval(t); resolve(false) }, 30000)
       })`,
    )

    const pressTab = async () => {
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9 })
      await sleep(120)
    }

    const measure = async () => {
      await pressTab()
      const ran = await evaluate(
        `new Promise((resolve) => {
           const start = window.__fixtureRuns ?? 0
           let clicks = 0
           const click = setInterval(() => {
             const b = document.querySelector('[data-testid="rerun"]')
             if (b && !b.disabled) b.click()
             if (++clicks > 12) clearInterval(click)
           }, 400)
           const t = setInterval(() => {
             if ((window.__fixtureRuns ?? 0) > start) { clearInterval(t); clearInterval(click); resolve(true) }
           }, 80)
           setTimeout(() => { clearInterval(t); clearInterval(click); resolve(false) }, 40000)
         })`,
      )
      if (!ran) throw new Error('fixture checks did not re-run')
    }

    const screenshot = async (file) => {
      const res = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
      await writeFile(join(OUT, file), Buffer.from(res.data, 'base64'))
    }

    await measure()
    await sleep(500)
    const light = await evaluate('JSON.stringify(window.__fixtureResults ?? null)')
    if (!light || light === 'null') {
      const body = await evaluate('document.body.innerText.slice(0, 600)', false)
      throw new Error(`no results. body: ${body}`)
    }
    await screenshot('tokens-light.png')

    await evaluate(`(() => { const b = document.querySelector('[data-testid="scheme"]'); b?.click(); return !!b })()`, false)
    const darkOk = await evaluate(
      `new Promise((resolve) => {
         const t = setInterval(() => {
           if (window.__fixtureResults?.scheme === 'dark') { clearInterval(t); resolve(true) }
         }, 100)
         setTimeout(() => { clearInterval(t); resolve(false) }, 20000)
       })`,
    )
    await measure()
    await sleep(400)
    const dark = await evaluate('JSON.stringify(window.__fixtureResults ?? null)')
    await screenshot('tokens-dark.png')

    const paletteJson = await evaluate('JSON.stringify(window.__mochiPalette ?? {})')
    await writeFile(join(OUT, 'results-light.json'), JSON.stringify(JSON.parse(light), null, 2))
    await writeFile(join(OUT, 'results-dark.json'), JSON.stringify(JSON.parse(dark), null, 2))
    await writeFile(join(OUT, 'palette.json'), JSON.stringify(JSON.parse(paletteJson), null, 2))

    const summarize = (label, payload) => {
      const list = payload?.results ?? []
      const fail = list.filter((r) => !r.pass)
      console.log(`\n=== ${label}: ${list.length - fail.length}/${list.length} pass ===`)
      for (const f of fail) console.log(`  FAIL ${f.id} · ${f.name} · actual=${f.actual} expected=${f.expected}`)
      return fail.length
    }
    const fails = summarize('LIGHT', JSON.parse(light)) + summarize('DARK', JSON.parse(dark))
    console.log(`\ndark toggle: ${darkOk}`)
    console.log(`artifacts: ${OUT}/`)
    process.exitCode = fails > 0 ? 2 : 0
  } finally {
    chrome.kill('SIGKILL')
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((error) => { console.error(error); process.exit(1) })
