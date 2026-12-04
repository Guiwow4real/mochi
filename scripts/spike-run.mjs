/**
 * Headless verification harness for the /__tokens fixture.
 *
 * Launches the puppeteer-provided Chromium (already on this machine) with a CDP port,
 * loads the fixture, waits for the in-page assertions, and writes:
 *   spike-artifacts/results-light.json
 *   spike-artifacts/results-dark.json
 *   spike-artifacts/css-vars.json
 *   spike-artifacts/tokens-light.png
 *   spike-artifacts/tokens-dark.png
 *
 * Usage: node scripts/spike-run.mjs [url]
 */
import { spawn } from 'node:child_process'
import { chromePath } from './chrome.mjs'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const URL_BASE = process.argv[2] ?? 'http://localhost:5199/__tokens'
const PORT = 9333
const CHROME = chromePath()
const OUT = 'spike-artifacts'
const PROFILE = join(tmpdir(), 'mochi-spike-profile')

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitForCdp() {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/version`)
      if (res.ok) return await res.json()
    } catch {
      /* not up yet */
    }
    await sleep(250)
  }
  throw new Error('CDP endpoint never came up')
}

async function newPage(url) {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, {
    method: 'PUT',
  })
  if (!res.ok) throw new Error(`open page failed: ${res.status}`)
  return await res.json()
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
    ws.addEventListener('error', (e) => reject(new Error(`ws error: ${e?.message ?? 'unknown'}`)))
  })

  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })

  return { ws, ready, send }
}

async function evaluate(cdp, expression, awaitPromise = true) {
  for (let attempt = 0; attempt < 40; attempt++) {
    try {
      const res = await cdp.send('Runtime.evaluate', {
        expression,
        awaitPromise,
        returnByValue: true,
        userGesture: true,
      })
      if (res.exceptionDetails) throw new Error(res.exceptionDetails.text ?? 'evaluate failed')
      return res.result.value
    } catch (error) {
      // A navigation (initial load, Vite full reload) destroys the execution context mid-await.
      if (!String(error.message).includes('Execution context was destroyed')) throw error
      await sleep(250)
    }
  }
  throw new Error(`evaluate never settled: ${expression.slice(0, 60)}`)
}

async function waitForReady(cdp) {
  for (let i = 0; i < 80; i++) {
    try {
      const state = await cdp.send('Runtime.evaluate', {
        expression: 'document.readyState',
        returnByValue: true,
      })
      if (state.result?.value === 'complete') return
    } catch {
      /* context not ready */
    }
    await sleep(200)
  }
  throw new Error('page never reached readyState=complete')
}

async function screenshot(cdp, file) {
  const res = await cdp.send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: true,
  })
  await writeFile(join(OUT, file), Buffer.from(res.data, 'base64'))
}

async function main() {
  if (!existsSync(CHROME)) throw new Error(`chromium not found at ${CHROME}`)
  await mkdir(OUT, { recursive: true })
  await rm(PROFILE, { recursive: true, force: true })

  const chrome = spawn(
    CHROME,
    [
      '--headless=new',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${PROFILE}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=1',
      '--window-size=1440,1400',
      'about:blank',
    ],
    { stdio: 'ignore', detached: false },
  )

  try {
    await waitForCdp()
    const page = await newPage(URL_BASE)
    const cdp = connect(page.webSocketDebuggerUrl)
    await cdp.ready
    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1400,
      deviceScaleFactor: 1,
      mobile: false,
    })

    const errors = await evaluate(
      cdp,
      `(() => { window.__spikeConsole = []; const orig = console.error
         console.error = (...a) => { window.__spikeConsole.push(a.map(String).join(' ')); orig(...a) }
         return true })()`,
      false,
    )
    void errors
    await waitForReady(cdp)
    // The app auto-runs the checks 350 ms after mount; wait for that pass to finish so the
    // keyboard-modality re-run is not raced by an older in-flight run.
    await evaluate(
      cdp,
      `new Promise((resolve) => {
         const t = setInterval(() => {
           if ((window.__spikeRuns ?? 0) >= 1) { clearInterval(t); resolve(true) }
         }, 100)
         setTimeout(() => { clearInterval(t); resolve(false) }, 30000)
       })`,
    )

    const pressTab = async () => {
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
      })
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
      })
      await sleep(120)
    }

    // Keyboard modality first: :focus-visible only matches after real key input, and the
    // focus-ring assertions would otherwise measure a non-focused element.
    const measure = async () => {
      await pressTab()
      const ran = await evaluate(
        cdp,
        `new Promise((resolve) => {
           const start = window.__spikeRuns ?? 0
           let clicks = 0
           const click = setInterval(() => {
             const b = document.querySelector('[data-testid="rerun"]')
             if (b && !b.disabled) b.click()
             if (++clicks > 12) clearInterval(click)
           }, 400)
           const t = setInterval(() => {
             if ((window.__spikeRuns ?? 0) > start) { clearInterval(t); clearInterval(click); resolve(true) }
           }, 80)
           setTimeout(() => { clearInterval(t); clearInterval(click); resolve(false) }, 40000)
         })`,
      )
      if (!ran) throw new Error('checks did not re-run')
    }

    await measure()

    await sleep(900)
    const light = await evaluate(cdp, 'JSON.stringify(window.__spikeResults ?? null)')
    if (!light || light === 'null') {
      const body = await evaluate(cdp, 'document.body.innerText.slice(0, 800)', false)
      const errs = await evaluate(cdp, 'JSON.stringify(window.__spikeConsole ?? [])', false)
      throw new Error(`fixture produced no results.\nbody: ${body}\nconsole: ${errs}`)
    }
    const vars = await evaluate(cdp, 'JSON.stringify(window.__spikeCssVars ?? {})')
    const paletteJson = await evaluate(cdp, 'JSON.stringify(window.__mochiPalette ?? {})')
    await screenshot(cdp, 'tokens-light.png')

    await evaluate(
      cdp,
      `(() => { const el = [...document.querySelectorAll('label, button')]
          .find((e) => e.textContent.trim() === 'Dark'); el?.click(); return !!el })()`,
      false,
    )
    const darkOk = await evaluate(
      cdp,
      `new Promise((resolve) => {
         const t = setInterval(() => {
           if (window.__spikeResults?.scheme === 'dark') { clearInterval(t); resolve(true) }
         }, 120)
         setTimeout(() => { clearInterval(t); resolve(false) }, 20000)
       })`,
    )
    await measure()
    await sleep(500)
    const dark = await evaluate(cdp, 'JSON.stringify(window.__spikeResults ?? null)')
    await screenshot(cdp, 'tokens-dark.png')

    const lightJson = JSON.parse(light)
    const darkJson = JSON.parse(dark)
    const varsJson = JSON.parse(vars)
    await writeFile(join(OUT, 'results-light.json'), JSON.stringify(lightJson, null, 2))
    await writeFile(join(OUT, 'results-dark.json'), JSON.stringify(darkJson, null, 2))
    await writeFile(join(OUT, 'css-vars.json'), JSON.stringify(varsJson, null, 2))
    await writeFile(join(OUT, 'palette.json'), JSON.stringify(JSON.parse(paletteJson), null, 2))

    const summarize = (label, payload) => {
      const res = payload?.results ?? []
      const fail = res.filter((r) => !r.pass)
      console.log(`\n=== ${label}: ${res.length - fail.length}/${res.length} pass ===`)
      for (const f of fail) console.log(`  FAIL ${f.id} · ${f.name} · actual=${f.actual} expected=${f.expected}`)
      return fail.length
    }
    const fails = summarize('LIGHT', lightJson) + summarize('DARK', darkJson)
    const consoleErrors = await evaluate(cdp, 'JSON.stringify(window.__spikeConsole ?? [])', false)
    if (JSON.parse(consoleErrors).length) console.log('\nconsole errors:', consoleErrors)
    console.log(`\ndark toggle: ${darkOk}`)
    console.log(`artifacts: ${OUT}/`)
    process.exitCode = fails > 0 ? 2 : 0
  } finally {
    chrome.kill()
  }
}

main().catch((e) => {
  console.error(e)
  process.exitCode = 1
})
