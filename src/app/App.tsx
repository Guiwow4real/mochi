import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { applyTokens, buildPalette } from '../design/palette'
import { Combobox, CommandPalette, Tabs, WindowedRows, type Option } from './controls'
import { setChrome } from './chromeStore'
import { runChecks, type CheckResult } from './checks'
import { marked } from 'marked'
import hljs from 'highlight.js/lib/core'
import typescript from 'highlight.js/lib/languages/typescript'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'

hljs.registerLanguage('typescript', typescript)
hljs.registerLanguage('bash', bash)
hljs.registerLanguage('json', json)

const MODELS: Option[] = Array.from({ length: 630 }, (_, i) => ({
  value: `p${i % 4}/model-${i + 1}`,
  label: `Model ${String(i + 1).padStart(3, '0')}`,
  hint: ['deepseek', 'rule91', 'opencode-go', 'github-copilot'][i % 4],
}))

const ROWS = Array.from({ length: 630 }, (_, i) => ({
  name: `Model ${String(i + 1).padStart(3, '0')}`,
  provider: ['deepseek', 'rule91', 'opencode-go', 'github-copilot'][i % 4],
  ctx: `${128 * (1 + (i % 8))}k`,
  cost: (0.1 + (i % 37) / 10).toFixed(2),
}))

const CODE = `export function resume(sessionId: string) {
  const handle = acp.load(sessionId, cwd)
  return handle.configOptions.find((o) => o.id === 'model')
}`

const STREAM = 'The snapshot is consistent: every session has a title and a working directory.'

type Scheme = 'light' | 'dark'

export function App() {
  const [seed, setSeed] = useState('#A8405F')
  const [scheme, setScheme] = useState<Scheme>('light')
  const [model, setModel] = useState(MODELS[0].value)
  const [tab, setTab] = useState('Context')
  const [palette, setPalette] = useState(false)
  const [results, setResults] = useState<CheckResult[]>([])
  const [streamed, setStreamed] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)

  const palette_ = useMemo(() => buildPalette(seed), [seed])

  useEffect(() => {
    applyTokens(palette_)
    document.documentElement.dataset.scheme = scheme
    window.__mochiSeed = seed
    window.__mochiLightPrimary = palette_.roles.light.primary
    window.__mochiPalette = palette_
  }, [palette_, seed, scheme])

  useEffect(() => {
    let i = 0
    const id = window.setInterval(() => {
      i += 3
      setStreamed(STREAM.slice(0, i))
      if (i >= STREAM.length) window.clearInterval(id)
    }, 24)
    return () => window.clearInterval(id)
  }, [])

  const rerun = async () => {
    await new Promise((r) => setTimeout(r, 40))
    setResults(await runChecks())
  }

  useEffect(() => {
    const id = window.setTimeout(() => void rerun(), 320)
    return () => window.clearTimeout(id)
  }, [scheme, seed])

  const passed = results.filter((r) => r.pass).length
  const failed = results.length - passed
  const highlighted = hljs.highlight(CODE, { language: 'typescript' }).value
  const proseHtml = marked.parse(streamed) as string

  useEffect(() => {
    setChrome({ title: 'Mochi · token fixture', project: '/__tokens', subtitle: 'design fixture' })
  }, [])

  return (
    <>
      <div className="fixture">

        <div className="row" style={{ justifyContent: 'space-between' }}>
          <div>
            <div style={{ font: '500 22px/28px inherit' }}>Mochi · token fixture</div>
            <div className="muted" style={{ fontSize: '12px' }}>
              /__tokens — Preact + own CSS. {results.length} assertions measured from the DOM.
            </div>
          </div>
          <div className="row">
            <div className="field" style={{ width: '120px' }}>
              <label className="lbl" for="seed">Seed</label>
              <input id="seed" value={seed} onInput={(e) => setSeed((e.target as HTMLInputElement).value)} />
            </div>
            <button className="btn tonal" onClick={() => setScheme(scheme === 'light' ? 'dark' : 'light')} data-testid="scheme">
              {scheme === 'light' ? 'Light' : 'Dark'}
            </button>
            <button className="btn" data-testid="rerun" onClick={() => void rerun()}>Re-run checks</button>
            <span className="chip" data-testid="verdict">
              {passed}/{results.length} · {failed === 0 && results.length > 0 ? 'PASS' : failed ? `${failed} failing` : '…'}
            </span>
          </div>
        </div>

        <section className="section" data-testid="results">
          <h2>Assertions</h2>
          <table className="tbl">
            <thead><tr><th style={{ width: '60px' }}> </th><th style={{ width: '90px' }}>id</th><th>assertion</th><th>actual</th><th>expected</th></tr></thead>
            <tbody>
              {results.map((r) => (
                <tr key={r.id} style={r.pass ? undefined : { background: 'var(--md-sys-color-error-container)' }}>
                  <td><span className={r.pass ? 'badge' : 'badge error'} data-testid="badge">{r.pass ? 'PASS' : 'FAIL'}</span></td>
                  <td className="t-mono" style={{ fontSize: '11px' }}>{r.id}</td>
                  <td style={{ fontSize: '13px' }}>{r.name}</td>
                  <td className="t-mono" style={{ fontSize: '11px' }}>{r.actual}</td>
                  <td className="t-mono" style={{ fontSize: '11px' }}>{r.expected}</td>
                </tr>
              ))}
              {results.length === 0 && <tr><td colSpan={5} className="muted">measuring…</td></tr>}
            </tbody>
          </table>
        </section>

        <section className="section" data-testid="s1">
          <h2>S1 · Generated palettes</h2>
          {(['primary', 'secondary', 'tertiary', 'neutral', 'neutralVariant', 'error'] as const).map((family) => (
            <div key={family} className="row row-blocks" style={{ marginBottom: '4px' }}>
              <span className="t-mono" style={{ width: '110px', fontSize: '11px', color: 'var(--md-sys-color-on-surface-variant)' }}>{family}</span>
              <div style={{ display: 'flex', gap: '2px' }} data-testid={`tones-${family}`}>
                {Object.entries(palette_.tones[family]).map(([tone, hex]) => (
                  <div key={tone} data-tone={tone} data-hex={hex} style={{ width: '40px', height: '40px', borderRadius: '4px', background: hex }} title={`tone ${tone}`} />
                ))}
              </div>
            </div>
          ))}
          <div className="row row-blocks" style={{ marginTop: '8px' }}>
            <span className="t-mono" style={{ width: '110px', fontSize: '11px', color: 'var(--md-sys-color-on-surface-variant)' }}>ramp (10)</span>
            <div style={{ display: 'flex', gap: '2px' }} data-testid="ramp-primary">
              {palette_.mantine.primary.map((hex, i) => (
                <div key={i} data-index={i} data-hex={hex} style={{ width: '40px', height: '40px', borderRadius: '4px', background: hex }} />
              ))}
            </div>
          </div>
        </section>

        <section className="section" data-testid="s2">
          <h2>S2 · Buttons + focus ring</h2>
          <div className="row" data-testid="row-buttons">
            <button className="btn" data-testid="b-filled">Filled</button>
            <button className="btn tonal" data-testid="b-tonal">Tonal</button>
            <button className="btn outlined" data-testid="b-outlined">Outlined</button>
            <button className="btn text" data-testid="b-text">Text</button>
            <button className="btn icon" aria-label="New session" data-testid="b-icon">+</button>
            <button className="btn" data-testid="b-focus">Focus target</button>
          </div>
          <table className="tbl" style={{ marginTop: '16px', width: '520px' }} data-testid="badge-sample">
            <tbody>
              <tr>
                <td style={{ width: '64px' }}><span className="badge">PASS</span></td>
                <td className="t-mono" style={{ fontSize: '11px' }}>s2.badge.sample</td>
                <td style={{ fontSize: '13px' }}>Badge and text share one baseline</td>
              </tr>
            </tbody>
          </table>
        </section>

        <section className="section" data-testid="s3">
          <h2>S3 · Outlined field</h2>
          <div className="row" style={{ alignItems: 'flex-start' }}>
            <div className="field" style={{ width: '280px' }}>
              <label className="lbl" for="f1">Working directory</label>
              <input id="f1" data-testid="f-input" value="C:\\projects\\example" />
              <span className="help">Used for new sessions</span>
            </div>
            <div className="field" style={{ width: '280px' }}>
              <label className="lbl" for="f2">Invalid value</label>
              <input id="f2" data-testid="f-error" aria-invalid="true" value="C:\\projects\\missing" />
              <span className="help error">Path does not exist</span>
            </div>
          </div>
        </section>

        <section className="section" data-testid="s4">
          <h2>S4 · Overlays (native dialog + popover)</h2>
          <div className="row">
            <button className="btn" data-testid="open-dialog" onClick={() => dialogRef.current?.showModal()}>Dialog</button>
            <button className="btn tonal" popovertarget="menu-1">Menu</button>
          </div>
        </section>

        <section className="section" data-testid="s5">
          <h2>S5 · Model combobox (630 options) + tabs</h2>
          <div className="row" data-testid="row-combo">
            <Combobox
              label="Model"
              options={MODELS}
              value={model}
              onChange={setModel}
              testId="combo"
              trailing={<span className="chip">xhigh</span>}
            />
          </div>
          <div className="row" style={{ marginTop: '16px' }}>
            <Tabs tabs={['Context', 'Steps', 'Changes', 'Plan']} value={tab} onChange={setTab} />
          </div>
        </section>

        <section className="section" data-testid="s6">
          <h2>S6 · 630 rows, windowed (no library)</h2>
          <WindowedRows
            count={ROWS.length}
            rowHeight={36}
            height={360}
            testId="vlist"
            header={<><span>Model</span><span>Provider</span><span style={{ textAlign: 'right' }}>Context</span><span style={{ textAlign: 'right' }}>$/M</span></>}
            renderRow={(i) => (
              <>
                <span>{ROWS[i].name}</span>
                <span>{ROWS[i].provider}</span>
                <span className="t-num" style={{ textAlign: 'right' }}>{ROWS[i].ctx}</span>
                <span className="t-num" style={{ textAlign: 'right' }}>{ROWS[i].cost}</span>
              </>
            )}
          />
        </section>

        <section className="section" data-testid="s7">
          <h2>S7 · Prose measure, code escape, diff</h2>
          <div className="m3-thread">
            <div className="m3-measure" data-testid="prose">
              <p className="t-body-lg" style={{ margin: 0 }} dangerouslySetInnerHTML={{ __html: proseHtml }} />
            </div>
            <div className="m3-wide" style={{ marginTop: '12px' }} data-testid="code-wide">
              <pre className="hljs t-mono" style={{ margin: 0, padding: '12px', borderRadius: '12px', background: 'var(--md-sys-color-surface-container-low)', overflowX: 'auto' }}
                data-testid="hljs" dangerouslySetInnerHTML={{ __html: highlighted }} />
            </div>
            <div className="m3-wide" style={{ marginTop: '12px' }} data-testid="diff">
              <div className="m3-diff">
                <div className="m3-diff-row" data-kind="ctx"><span className="m3-diff-gutter">1</span><span className="m3-diff-marker"> </span><span className="m3-diff-text">mochi</span></div>
                <div className="m3-diff-row" data-kind="del" data-testid="diff-del"><span className="m3-diff-gutter">2</span><span className="m3-diff-marker">-</span><span className="m3-diff-text">line2</span></div>
                <div className="m3-diff-row" data-kind="add" data-testid="diff-add"><span className="m3-diff-gutter">2</span><span className="m3-diff-marker">+</span><span className="m3-diff-text">line2-edited</span></div>
              </div>
            </div>
          </div>
        </section>

        <p className="muted" style={{ fontSize: '12px' }}>
          Preact {`11`} · own CSS · 4 hand-written controls · palette generated from one seed.
        </p>

      <dialog ref={dialogRef} className="m3" data-testid="dialog">
        <h2>Approval needed</h2>
        <p>Run this command in the project folder?</p>
        <div className="actions">
          <button className="btn text" onClick={() => dialogRef.current?.close()}>Cancel</button>
          <button className="btn" onClick={() => dialogRef.current?.close()}>Allow once</button>
        </div>
      </dialog>

      <div popover="auto" className="menu" id="menu-1" data-testid="menu">
        <button>Resume session</button>
        <button>Fork session</button>
        <button>Export HTML</button>
      </div>


      <CommandPalette
        open={palette}
        items={[
          { id: 'home', label: 'Go to Home', group: 'Navigate' },
          { id: 'sessions', label: 'Go to Sessions', group: 'Navigate' },
          { id: 'models', label: 'Go to Models', group: 'Navigate' },
          { id: 'new', label: 'New session', group: 'Actions' },
          { id: 'inspector', label: 'Toggle inspector', group: 'Actions' },
        ]}
        onPick={() => setPalette(false)}
        onClose={() => setPalette(false)}
      />
      </div>
    </>
  )
}
