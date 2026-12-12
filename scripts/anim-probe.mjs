/**
 * Measure what an animation actually costs in the running app.
 *
 * Launch the app with the DevTools port open (see TAURI_CONFIG in the notes
 * below), then point this at a real transcript so the numbers include the
 * message list:
 *
 *   node scripts/anim-probe.mjs 9223 before "C:/Users/me/.omp/.../x.jsonl"
 *
 * Reports, per scenario: frame interval percentiles (requestAnimationFrame),
 * layout / style-recalc counts from the Performance domain, and main-thread
 * task time. Throttling the CPU 4x keeps a fast laptop from hiding the cost.
 */
const port = Number(process.argv[2] ?? 9223)
const label = process.argv[3] ?? 'run'
const session = process.argv[4] ?? ''
const rates = (process.argv[5] ?? '1,4').split(',').map(Number)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json())
const page = list.find((t) => t.type === 'page')
if (!page) {
  console.error('no page target on', port, JSON.stringify(list.map((t) => [t.type, t.url])))
  process.exit(2)
}

const socket = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

let id = 0
const pending = new Map()
socket.addEventListener('message', (event) => {
  const data = JSON.parse(event.data)
  if (data.id === undefined) return
  const entry = pending.get(data.id)
  if (!entry) return
  pending.delete(data.id)
  data.error ? entry.reject(new Error(data.error.message)) : entry.resolve(data.result)
})
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const messageId = ++id
    pending.set(messageId, { resolve, reject })
    socket.send(JSON.stringify({ id: messageId, method, params }))
  })

const evaluate = async (expression) => {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text + ' :: ' + expression.slice(0, 60))
  return result.result?.value
}

await send('Runtime.enable')
await send('Performance.enable')

const counters = async () => {
  const { metrics } = await send('Performance.getMetrics')
  const pick = (name) => metrics.find((m) => m.name === name)?.value ?? 0
  return {
    layout: pick('LayoutCount'),
    layoutMs: pick('LayoutDuration') * 1000,
    recalc: pick('RecalcStyleCount'),
    recalcMs: pick('RecalcStyleDuration') * 1000,
    taskMs: pick('TaskDuration') * 1000,
    scriptMs: pick('ScriptDuration') * 1000,
  }
}

const sample = (ms) =>
  evaluate(`new Promise((resolve) => {
    const deltas = []
    let last = performance.now()
    const start = last
    const loop = (now) => {
      deltas.push(now - last)
      last = now
      if (now - start < ${ms}) requestAnimationFrame(loop)
      else {
        const sorted = deltas.slice(2).sort((a, b) => a - b)
        const at = (p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] ?? 0
        resolve({
          frames: sorted.length,
          hz: +(1000 / (sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length))).toFixed(0),
          p50: +at(0.5).toFixed(2),
          p95: +at(0.95).toFixed(2),
          max: +Math.max(...sorted).toFixed(2),
          over2x: sorted.filter((d) => d > 2 * at(0.5)).length,
        })
      }
    }
    requestAnimationFrame(loop)
  })`)

const scenario = async (name, prepare, ms = 1600) => {
  if (prepare) await prepare()
  await sleep(150)
  const before = await counters()
  const frames = await sample(ms)
  const after = await counters()
  const scale = 1000 / ms
  return {
    name,
    ...frames,
    layout: +(after.layout - before.layout).toFixed(0),
    layoutMs: +((after.layoutMs - before.layoutMs) * scale).toFixed(1),
    recalc: +(after.recalc - before.recalc).toFixed(0),
    recalcMs: +((after.recalcMs - before.recalcMs) * scale).toFixed(1),
    taskMs: +((after.taskMs - before.taskMs) * scale).toFixed(0),
  }
}

if (session) {
  const opened = await evaluate(`(async () => {
    location.hash = '#/?session=' + encodeURIComponent(${JSON.stringify(session)})
    await new Promise((r) => setTimeout(r, 2600))
    return {
      blocks: document.querySelectorAll('.ev, .blk, .msg').length,
      nodes: document.querySelectorAll('.route-page *').length,
      composers: document.querySelectorAll('.fx-composer').length,
    }
  })()`)
  console.log('opened session:', JSON.stringify(opened))
}

const results = []
for (const rate of rates) {
  await send('Emulation.setCPUThrottlingRate', { rate })
  await sleep(400)

  results.push(
    await scenario(`idle @${rate}x`, async () => {
      await evaluate(`document.querySelectorAll('.fx-composer').forEach((e) => e.setAttribute('data-fx-state','idle'))`)
    }),
  )

  results.push(
    await scenario(`thinking ring @${rate}x`, async () => {
      await evaluate(`document.querySelectorAll('.fx-composer').forEach((e) => e.setAttribute('data-fx-state','thinking'))`)
    }),
  )

  results.push(
    await scenario(`sidebar toggle @${rate}x`, () => {
      void evaluate(
        `(async () => {
          const press = () => document.querySelector('.sidebar-toggle')?.click()
          press()
          await new Promise((r) => setTimeout(r, 600))
          press()
        })()`,
      )
    }),
  )

  results.push(
    await scenario(`context menu @${rate}x`, () => {
      void evaluate(
        `(async () => {
          const row = document.querySelector('.srow.child') ?? document.querySelector('.srow')
          row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 220, clientY: 240 }))
          await new Promise((r) => setTimeout(r, 700))
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        })()`,
      )
    }),
  )

  await send('Emulation.setCPUThrottlingRate', { rate: 1 })
  await evaluate(`document.querySelectorAll('.fx-composer').forEach((e) => e.setAttribute('data-fx-state','idle'))`)
  await sleep(250)
}

const header = ['scenario', 'hz', 'p50', 'p95', 'max', '>2x', 'layout', 'recalc', 'layoutMs/s', 'recalcMs/s', 'taskMs/s']
console.log(`\n${label}`)
console.log(header.join('\t'))
for (const row of results) {
  console.log(
    [row.name, row.hz, row.p50, row.p95, row.max, row.over2x, row.layout, row.recalc, row.layoutMs, row.recalcMs, row.taskMs].join('\t'),
  )
}

const { writeFile, mkdir } = await import('node:fs/promises')
await mkdir('spike-artifacts/perf', { recursive: true })
await writeFile(`spike-artifacts/perf/${label}.json`, JSON.stringify(results, null, 2))
socket.close()
