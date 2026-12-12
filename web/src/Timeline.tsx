import { useState } from 'react'
import type { CheckRow } from './types.ts'
import type { TimedMonitor } from './useDashboard.ts'
import './timeline.css'

const HOUR = 3_600_000
type Period = 'day' | 'week'

type Props = {
  monitors: TimedMonitor[]
  history: Record<number, CheckRow[] | null>
  generatedAt: string
}
type Selection = { monitorId: number; index: number }

const formatTime = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
})
const checkTime = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
})

function makeRow(monitor: TimedMonitor, checks: CheckRow[] | null | undefined, end: number, period: Period) {
  const size = (period === 'day' ? 3 : 24) * HOUR
  const count = period === 'day' ? 8 : 7
  const expected = period === 'day' ? monitor.checks_24h : monitor.checks_7d
  const start = end - size * count
  const buckets = Array.from({ length: count }, (): CheckRow[] => [])
  const windowChecks = (checks ?? []).filter((check) => {
    const at = Date.parse(check.checked_at)
    return at >= start && at <= end
  })
  for (const check of windowChecks) {
    const index = Math.min(count - 1, Math.floor((Date.parse(check.checked_at) - start) / size))
    buckets[index].push(check)
  }

  // The log is capped at 24 observations. Only mark uncovered time as empty
  // when the log accounts for the whole window.
  const complete = checks != null && expected === windowChecks.length
  const slots = buckets.map((records, index) => {
    const from = start + size * index
    const to = from + size
    const failed = records.filter((check) => !check.ok)
    const state = failed.length ? 'failed' : records.length ? 'passed' : complete ? 'empty' : 'missing'
    const label = records.length
      ? (records.length - failed.length) + ' of ' + records.length + ' passed'
      : complete ? 'No checks recorded' : 'No data in this log'
    return { records, failed, state, label, from, to, index }
  })
  return { monitor, slots, complete, available: checks != null }
}

function interval(from: number, to: number) {
  return formatTime.format(from) + ' – ' + formatTime.format(to)
}

export function Timeline({ monitors, history, generatedAt }: Props) {
  const [period, setPeriod] = useState<Period>('week')
  const [selection, setSelection] = useState<Selection | null>(null)
  const rows = monitors.map((monitor) => makeRow(monitor, history[monitor.id], Date.parse(generatedAt), period))
  const cells = rows.filter((row) => row.available).flatMap(({ monitor, slots }) => slots.map((slot) => ({
    monitor, slot, monitorId: monitor.id, index: slot.index,
  })))
  const latestFailure = cells.filter(({ slot }) => slot.failed.length > 0).sort((a, b) =>
    Date.parse(b.slot.failed[0].checked_at) - Date.parse(a.slot.failed[0].checked_at))[0]
  const selected = cells.find((cell) =>
    cell.monitorId === selection?.monitorId && cell.index === selection.index)
  const latest = cells.filter(({ slot }) => slot.records.length > 0).sort((a, b) =>
    Date.parse(b.slot.records[0].checked_at) - Date.parse(a.slot.records[0].checked_at))[0]
  const active = selected ?? latestFailure ?? latest
  const jump = active === latestFailure ? latest : latestFailure
  const axisTime = new Intl.DateTimeFormat(undefined, period === 'week'
    ? { month: 'short', day: 'numeric' } : { hour: 'numeric', minute: '2-digit' })
  const partial = rows.some((row) => !row.complete)

  return (
    <section className="timeline" aria-label="Check timeline">
      <div className="timeline-head">
        <div>
          <h3>Check timeline</h3>
          <p>Each block shows how many checks passed in {period === 'day' ? '3 hours' : '24 hours'}. Select one for details.</p>
        </div>
        <div className="choice" role="group" aria-label="Timeline period">
          {(['day', 'week'] as const).map((value) => (
            <button key={value} aria-pressed={period === value} onClick={() => {
              setPeriod(value)
              setSelection(null)
            }}>{value === 'day' ? '24 hours' : '7 days'}</button>
          ))}
        </div>
      </div>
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
                {slots.map((slot) => (
                  <button
                    key={slot.index}
                    className={slot.state + (slot.records.length >= 10 ? ' dense' : '')}
                    title={interval(slot.from, slot.to) + ' · ' + slot.label}
                    aria-label={[monitor.name, interval(slot.from, slot.to), slot.label].join(', ')}
                    aria-pressed={active?.monitorId === monitor.id && active.index === slot.index}
                    onClick={() => setSelection({ monitorId: monitor.id, index: slot.index })}
                  >
                    {slot.records.length ? (slot.records.length - slot.failed.length) + '/' + slot.records.length
                      : slot.state === 'empty' ? '—' : '…'}
                  </button>
                ))}
              </div>
            ) : <p>History unavailable.</p>}
          </div>
        ))}
        <div className="timeline-axis" aria-hidden="true">
          <span>{period === 'day' ? '24 hours earlier' : '7 days earlier'}</span><span>Snapshot time</span>
        </div>
      </div>
      <p className="legend">
        <span className="pass-key">All shown passed</span><span className="fail-key">Includes a failure</span>
        <span>— No check</span>{partial && <span>… Outside available data</span>}
      </p>
      {partial && <p className="timeline-note">Partial history. This view uses up to 24 recent checks per service. The cards use all checks in each period.</p>}
      {active && (
        <div className="readout" aria-live="polite" aria-atomic="true">
          <div>
            <strong>{active.monitor.name}</strong>
            <p>{interval(active.slot.from, active.slot.to)} · Local time</p>
          </div>
          <div>
            <strong>{active.slot.label}</strong>
            {active.slot.failed[0] && <Observation check={active.slot.failed[0]} />}
            {active.slot.records[0]?.ok && <Observation check={active.slot.records[0]} />}
          </div>
          {jump && jump !== active && (
            <button onClick={() => setSelection({ monitorId: jump.monitorId, index: jump.index })}>
              {jump === latestFailure ? 'Latest failure' : 'Latest check'}
            </button>
          )}
        </div>
      )}
    </section>
  )
}

function Observation({ check }: { check: CheckRow }) {
  const result = check.status_code === null ? 'No HTTP response' : 'HTTP ' + check.status_code
  return (
    <p>
      {check.ok ? 'Latest success' : 'Latest failure'} ·{' '}
      <time dateTime={check.checked_at}>{checkTime.format(Date.parse(check.checked_at))}</time>
      {' · '}{result}{check.latency_ms === null ? '' : ' · ' + check.latency_ms + ' ms'}
    </p>
  )
}
