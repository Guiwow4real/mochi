/**
 * Start-page environment panel.
 *
 * Deliberately one panel, not six floating cards: this is a status readout for the machine
 * you already have, not a landing-page feature grid. It is read-only and the boot reveal is
 * the only one-time moment.
 */
import { useEffect, useRef, useState } from 'preact/hooks'
import { Icon } from './icons'
import { demoEnv, readEnvironment, type EnvReport } from './env'
import { getFxSnapshot } from './fx'

type Fact = {
  key: string
  label: string
  icon: string
  value: string
  detail: string
  tone?: 'ok' | 'warn' | 'err'
}

const TOTAL = 5
let bootScanPlayed = false

function factsOf(report: EnvReport): Fact[] {
  const toolsOn = report.tools.filter((tool) => tool.available)
  return [
    {
      key: 'git',
      label: 'Git',
      icon: 'branch',
      value: report.git.repo ? `${report.git.branch}${report.git.dirty ? ` · ${report.git.dirty} changed` : ' · clean'}` : 'No repository',
      detail: report.git.repo ? 'working tree' : 'not a git working tree',
      tone: report.git.repo ? (report.git.dirty > 0 ? 'warn' : 'ok') : undefined,
    },
    {
      key: 'rules',
      label: 'Rules',
      icon: 'file',
      value: report.rules.length > 0 ? `${report.rules.length} files` : 'None',
      detail: report.rules.map((rule) => rule.name).join(', ') || 'no rule files found',
      tone: report.rules.length > 0 ? 'ok' : undefined,
    },
    {
      key: 'skills',
      label: 'Skills',
      icon: 'spark',
      value: report.skills.length > 0 ? `${report.skills.length} available` : 'None',
      detail: report.skills.slice(0, 4).map((skill) => skill.name).join(', ') || 'no skills installed',
      tone: report.skills.length > 0 ? 'ok' : undefined,
    },
    {
      key: 'mcp',
      label: 'MCP',
      icon: 'grid',
      value: report.mcp.length > 0 ? `${report.mcp.length} servers` : 'None',
      detail: report.mcp.map((server) => server.name).join(', ') || 'no servers configured',
      tone: report.mcp.length > 0 ? 'ok' : undefined,
    },
    {
      key: 'tools',
      label: 'Toolchain',
      icon: 'terminal',
      value: toolsOn.length > 0 ? `${toolsOn.length} ready` : 'None',
      detail: toolsOn.slice(0, 6).map((tool) => tool.name).join(', ') || 'nothing on PATH',
      tone: toolsOn.length > 0 ? 'ok' : undefined,
    },
  ]
}

export function EnvDashboard(props: { cwd: string }) {
  const initialFx = getFxSnapshot().effective
  const [report, setReport] = useState<EnvReport | null>(null)
  const [discovered, setDiscovered] = useState(bootScanPlayed || initialFx === 'off' ? TOTAL : 0)
  const [booted, setBooted] = useState(!bootScanPlayed && initialFx !== 'off')
  const timers = useRef<number[]>([])

  useEffect(() => {
    let live = true
    readEnvironment(props.cwd)
      .then((next) => {
        if (live) setReport(next)
      })
      .catch(() => {
        if (live) setReport(demoEnv(props.cwd))
      })
    return () => {
      live = false
    }
  }, [props.cwd])

  useEffect(() => {
    if (bootScanPlayed) return
    bootScanPlayed = true
    if (getFxSnapshot().effective === 'off') {
      setDiscovered(TOTAL)
      setBooted(false)
      return
    }
    setBooted(true)
    for (let step = 1; step <= TOTAL; step += 1) {
      timers.current.push(window.setTimeout(() => setDiscovered(step), 70 + step * 120))
    }
    const finish = window.setTimeout(() => setBooted(false), 900)
    const skip = () => {
      for (const timer of timers.current) window.clearTimeout(timer)
      timers.current = []
      window.clearTimeout(finish)
      setDiscovered(TOTAL)
      setBooted(false)
    }
    window.addEventListener('pointerdown', skip, { capture: true, once: true })
    window.addEventListener('keydown', skip, { capture: true, once: true })
    return () => {
      window.removeEventListener('pointerdown', skip, { capture: true })
      window.removeEventListener('keydown', skip, { capture: true })
      window.clearTimeout(finish)
      for (const timer of timers.current) window.clearTimeout(timer)
    }
  }, [])

  const data = report ?? demoEnv(props.cwd)
  const facts = factsOf(data)
  const scanning = booted && discovered < TOTAL
  const seconds = (data.elapsedMs / 1000).toFixed(1)

  return (
    <section class="env-dash" aria-label="Environment" data-live={scanning ? 'true' : 'false'}>
      <div class="env-head" data-live={scanning ? 'true' : 'false'}>
        <span class="env-live" aria-hidden="true" />
        <span class="env-title">{scanning ? 'Reading environment' : 'Environment'}</span>
        <span class="env-meta">{scanning ? `${discovered}/${TOTAL}` : `${seconds}s`}</span>
        {scanning && (
          <button
            class="env-skip"
            onClick={() => {
              setDiscovered(TOTAL)
              setBooted(false)
            }}
          >
            Skip
          </button>
        )}
      </div>
      <div class="env-progress" aria-hidden="true">
        <span style={`transform:scaleX(${discovered / TOTAL})`} />
      </div>
      <div class="env-facts">
        {facts.map((fact, index) => (
          <div
            key={fact.key}
            class="env-fact"
            data-in={discovered > index ? 'true' : 'false'}
            data-tone={fact.tone ?? 'idle'}
          >
            <span class="env-key">
              <Icon name={fact.icon} size={12} />
              {fact.label}
            </span>
            <span class="env-val" title={fact.value}>{fact.value}</span>
            <span class="env-detail" title={fact.detail}>
              {fact.detail}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}
