import { useRef, useState } from 'react'
import { checkCoverage } from './checkCounts.ts'
import { fullTimeline, reportName, type Period } from './historyModel.ts'
import type { TimedMonitor } from './useDashboard.ts'
import './report.css'

type Props = { monitors: TimedMonitor[]; generatedAt: string; outdated: boolean; sample?: boolean }

function uptime(m: TimedMonitor, period: Period, end: number) {
  const percent = period === '24h' ? m.uptime_24h : m.uptime_7d
  const count = period === '24h' ? m.checks_24h : m.checks_7d
  if (count === 0) return percent === null ? 'no checks' : 'unavailable'
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0 || percent > 100 ||
    (count !== undefined && (!Number.isSafeInteger(count) || count < 0))) return 'unavailable'
  const rate = percent.toFixed(1) + '%'
  if (count === undefined) return rate + ' (count unknown)'
  const full = fullTimeline(m, period, end)
  if (full) return rate + ' (' + full.passed + '/' + count + ' passed)'
  // At one decimal of precision, large samples can have multiple possible numerators.
  const passed = Math.round(percent * count / 100)
  if (count < 1000 && Math.abs(100 * passed / count - percent) <= 0.05 + 1e-9) {
    return rate + ' (' + passed + '/' + count + ' passed)'
  }
  return rate + ' (' + count + ' checks)'
}

function utc(value: string) {
  if (!Number.isFinite(Date.parse(value))) return 'time unavailable'
  return new Date(value).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
}

function coverage(monitor: TimedMonitor, period: '24h' | '7d') {
  const value = checkCoverage(monitor, period)
  return period + (value ? ' ' + value.percent + ' (' + value.ratio + ')' : ' unavailable')
}

function service(m: TimedMonitor, outdated: boolean, end: number) {
  // Leave URLs, multiline labels and incident notes out of the handoff.
  const name = reportName(m)
  const lastFailure = fullTimeline(m, '7d', end)?.buckets.findLast(b => b.latest_failure)?.latest_failure
  const status = outdated ? 'Unknown (refresh failed)' : m.overdue ? 'Unknown (check overdue)'
    : !m.lastCheckedAt || m.state === 'unknown' ? 'Unknown' : m.state === 'up' ? 'Up' : 'Down'
  const result = m.state === 'up' ? 'passed' : m.state === 'down' ? 'failed' : 'unverified'
  return [
    name + ' — ' + status,
    m.lastCheckedAt ? 'Last check ' + utc(m.lastCheckedAt) + ' · ' + result : 'No verified check time',
    'Observed uptime · 24h ' + uptime(m, '24h', end) + ' · 7d ' + uptime(m, '7d', end),
    'Coverage of five-minute periods · ' + coverage(m, '24h') + ' · ' + coverage(m, '7d'),
    lastFailure && 'Last failure in 7d · ' + utc(lastFailure.checked_at) + ' · ' +
      (lastFailure.status_code === null ? 'No HTTP response' : 'HTTP ' + lastFailure.status_code),
    m.open_incident && 'Incident open at snapshot since ' + utc(m.open_incident.started_at),
  ].filter(Boolean).join('\n')
}

export function StatusReport({ monitors, generatedAt, outdated, sample = false }: Props) {
  const field = useRef<HTMLTextAreaElement>(null)
  const [feedback, setFeedback] = useState<{ text: string; message: string }>()
  if (!monitors.length) return null
  const text = [
    (sample ? 'Fictional example · ' : '') + 'Status Monitor · Snapshot ' + utc(generatedAt),
    ...monitors.map(m => service(m, outdated, Date.parse(generatedAt))),
  ].join('\n\n')

  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback({ text, message: 'Report copied.' })
    } catch {
      field.current?.focus()
      field.current?.select()
      setFeedback({ text, message: 'Copy was blocked. Copy the selected text manually or download it.' })
    }
  }

  return (
    <details className="status-report">
      <summary>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
          <path d="M5 3h10l4 4v14H5zM14 3v5h5M8 12h8M8 16h6" />
        </svg>
        Status report
        <span>Copy or download</span>
      </summary>
      <textarea ref={field} aria-label="Status report text" readOnly value={text} rows={9} />
      <div>
        <button type="button" onClick={copy}>Copy report</button>
        <a download={sample ? 'sample-report.txt' : 'status-report.txt'} href={'data:text/plain;charset=utf-8,' + encodeURIComponent(text)}>Download .txt</a>
        <span aria-live="polite">{feedback?.text === text && feedback.message}</span>
      </div>
    </details>
  )
}
