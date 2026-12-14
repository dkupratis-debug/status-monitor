import { useState } from 'react'
import { historyCsv, makeRow, type Period, type Slot } from './historyModel.ts'
import type { CheckRow, Observation } from './types.ts'
import type { TimedMonitor } from './useDashboard.ts'
import './timeline.css'

type Props = {
  monitors: TimedMonitor[]
  history: Record<number, CheckRow[] | null>
  generatedAt: string
  sample?: boolean
}
type Selection = { monitorId: number; index: number }
type Metric = 'Checks' | 'Coverage' | 'P95 latency'

const formatTime = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
})
const checkTime = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
})

function interval(from: number, to: number) {
  return formatTime.format(from) + ' – ' + formatTime.format(to)
}

function metricValue(slot: Slot, metric: Metric, peak: number) {
  if (metric === 'Checks') return {
    text: slot.checks ? slot.passed + '/' + slot.checks : slot.state === 'missing' ? '…' : '—',
    label: slot.label, tone: slot.state, fraction: null,
  }
  if (metric === 'Coverage' && slot.covered_slots !== null) {
    const fraction = slot.covered_slots / slot.capacity
    return {
      text: fraction > 0 && fraction < .01 ? '<1%' : fraction < 1 && fraction > .99
        ? '>99%' : Math.round(100 * fraction) + '%',
      fraction, tone: fraction === 1 ? 'passed' : 'gap',
      label: slot.covered_slots + ' of ' + slot.capacity + ' periods covered',
    }
  }
  if (metric === 'P95 latency' && slot.p95_ms !== null) {
    return {
      text: String(slot.p95_ms), fraction: slot.p95_ms / peak, tone: 'timed',
      label: '95th percentile ' + slot.p95_ms + ' ms',
    }
  }
  return { text: '—', label: 'No measurement', tone: 'empty', fraction: null }
}

export function Timeline({ monitors, history, generatedAt, sample = false }: Props) {
  const [period, setPeriod] = useState<Period>('7d')
  const [selection, setSelection] = useState<Selection | null>(null)
  const [choice, setChoice] = useState<Metric>('Checks')
  const rows = monitors.map((monitor) => makeRow(monitor, history[monitor.id], Date.parse(generatedAt), period))
  const cells = rows.filter((row) => row.available).flatMap(({ monitor, slots }) => slots.map((slot) => ({
    monitor, slot, monitorId: monitor.id, index: slot.index,
  })))
  const latestFailure = cells.filter(({ slot }) => slot.latest_failure).sort((a, b) =>
    Date.parse(b.slot.latest_failure!.checked_at) - Date.parse(a.slot.latest_failure!.checked_at))[0]
  const selected = cells.find((cell) =>
    cell.monitorId === selection?.monitorId && cell.index === selection.index)
  const latest = cells.filter(({ slot }) => slot.latest).sort((a, b) =>
    Date.parse(b.slot.latest!.checked_at) - Date.parse(a.slot.latest!.checked_at))[0]
  const slowest = cells.filter(cell => cell.slot.p95_ms !== null)
    .sort((a, b) => b.slot.p95_ms! - a.slot.p95_ms!)[0]
  const lowest = cells.filter(cell => cell.slot.covered_slots !== null)
    .sort((a, b) => a.slot.covered_slots! - b.slot.covered_slots!)[0]
  const peak = Math.max(1, slowest?.slot.p95_ms ?? 0)
  const csv = historyCsv(rows, sample)
  const metric = csv ? choice : 'Checks'
  const featured = metric === 'Coverage' ? lowest : metric === 'P95 latency' ? slowest : latestFailure
  const active = selected ?? featured ?? latest ?? cells[0]
  const jump = active === featured ? latest : featured
  const jumpLabel = jump === latest ? 'Latest check' : metric === 'Coverage' ? 'Lowest coverage'
    : metric === 'P95 latency' ? 'Highest p95' : 'Latest failure'
  const axisTime = new Intl.DateTimeFormat(undefined, period === '7d'
    ? { month: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' })
  const partial = rows.some((row) => !row.complete)

  return (
    <section className="timeline" aria-label="Check timeline">
      <div className="timeline-head">
        <div>
          <h3>Check timeline</h3>
          <p>Each block covers {period === '24h' ? '3 hours' : '24 hours'}. Select one for details.</p>
        </div>
        <div className="choice" role="group" aria-label="Timeline period">
          {(['24h', '7d'] as const).map((value) => (
            <button key={value} aria-pressed={period === value} onClick={() => {
              setPeriod(value)
              setSelection(null)
            }}>{value === '24h' ? '24 hours' : '7 days'}</button>
          ))}
        </div>
      </div>
      {csv && (
        <div className="timeline-tools">
          <div className="choice" role="group" aria-label="Timeline metric">
            {(['Checks', 'Coverage', 'P95 latency'] as const).map(value => (
              <button key={value} aria-pressed={metric === value} onClick={() => {
                setChoice(value)
                setSelection(null)
              }}>{value}</button>
            ))}
          </div>
          <a download={(sample ? 'sample-' : '') + 'history-' + period + '.csv'}
            href={'data:text/csv;charset=utf-8,' + encodeURIComponent(csv)}>Download CSV ↓</a>
        </div>
      )}
      <div className="timeline-grid">
        <div className="timeline-row axis-labels" aria-hidden="true">
          <span>Period ending</span>
          <div className="blocks">
            {rows[0]?.slots.map((slot) => <span key={slot.index}>{axisTime.format(slot.to)}</span>)}
          </div>
        </div>
        {rows.map(({ monitor, slots, available }) => (
          <div className="timeline-row" key={monitor.id}>
            <strong>{monitor.name}</strong>
            {available ? (
              <div className="blocks">
                {slots.map((slot) => {
                  const { text, label, tone, fraction } = metricValue(slot, metric, peak)
                  const range = interval(slot.from, slot.to)
                  return (
                    <button
                      key={slot.index}
                      className={tone + (text.length >= 5 ? ' dense' : '')}
                      title={range + ' · ' + label}
                      aria-label={[monitor.name, range, label].join(', ')}
                      aria-pressed={active?.monitorId === monitor.id && active.index === slot.index}
                      onClick={() => setSelection({ monitorId: monitor.id, index: slot.index })}
                    >
                      {metric === 'Checks' && slot.checks
                        ? <span className="check-ratio">{slot.passed}<span>/</span><span>{slot.checks}</span></span>
                        : text}
                      {fraction !== null && (
                        <svg width="100%" height="4" aria-hidden="true">
                          <rect width={fraction * 100 + '%'} height="4" rx="2" fill="currentColor" />
                        </svg>
                      )}
                    </button>
                  )
                })}
              </div>
            ) : <p>History unavailable.</p>}
          </div>
        ))}
        <div className="timeline-axis" aria-hidden="true">
          <span>{period === '24h' ? '24 hours earlier' : '7 days earlier'}</span><span>Snapshot time</span>
        </div>
      </div>
      {metric === 'Checks' ? (
        <p className="legend">
          <span className="pass-key">All shown passed</span><span className="fail-key">Includes a failure</span>
          <span>— No check</span>{partial && <span>… Outside available data</span>}
        </p>
      ) : metric === 'Coverage' ? (
        <p>Share of five-minute periods with a check. Empty periods tell us nothing about availability.</p>
      ) : (
        <p>Time in milliseconds at or below which 95% of recorded latencies fall. Bars share one scale. A dash means no latency was recorded.</p>
      )}
      {partial && <p className="timeline-note">Partial history. Some rows use up to 24 recent checks. The cards use all checks in each period.</p>}
      {active && (
        <div className="readout" aria-live="polite" aria-atomic="true">
          <div>
            <strong>{active.monitor.name}</strong>
            <p>{interval(active.slot.from, active.slot.to)} · Local time</p>
          </div>
          <div>
            <strong>{active.slot.label}</strong>
            {active.slot.latest_failure && <Reading check={active.slot.latest_failure} />}
            {active.slot.latest?.ok && <Reading check={active.slot.latest} />}
          </div>
          {active.slot.covered_slots !== null && (
            <div>
              <strong>{active.slot.covered_slots}/{active.slot.capacity} periods covered</strong>
              <p>P95 latency · {active.slot.p95_ms === null ? 'Unavailable' : active.slot.p95_ms + ' ms'}</p>
            </div>
          )}
          {jump && jump !== active && (
            <button onClick={() => setSelection({ monitorId: jump.monitorId, index: jump.index })}>
              {jumpLabel}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function Reading({ check }: { check: Observation }) {
  const result = check.status_code === null ? 'No HTTP response' : 'HTTP ' + check.status_code
  return (
    <p>
      {check.ok ? 'Latest success' : 'Latest failure'} ·{' '}
      <time dateTime={check.checked_at}>{checkTime.format(Date.parse(check.checked_at))}</time>
      {' · '}{result}{check.latency_ms === null ? '' : ' · ' + check.latency_ms + ' ms'}
    </p>
  )
}
