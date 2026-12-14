import { RailScene, type Theme } from './RailScene.tsx'
import { StatusReport } from './StatusReport.tsx'
import { Timeline } from './Timeline.tsx'
import type { TimelineBucket } from './types.ts'
import type { TimedMonitor } from './useDashboard.ts'

// Handcrafted teaching data. Both charts and the report use the same fixed snapshot.
const generatedAt = '2026-12-07T12:00:00Z'
function block(hoursAgo: number, count: number, p95: number, failed = 0): TimelineBucket {
  const end = Date.parse(generatedAt) - hoursAgo * 3_600_000
  const time = (minutes: number) => new Date(end - minutes * 60_000).toISOString()
  return {
    checks: count, passed: count - failed, covered_slots: count,
    p95_ms: count ? p95 : null,
    latest: count ? {
      checked_at: time(2), ok: true, latency_ms: count === 1 ? p95 : 68, status_code: 200,
    } : null,
    latest_failure: failed ? {
      checked_at: time(7), ok: false, latency_ms: 124, status_code: 503,
    } : null,
  }
}

function example(id: number, name: string, issue: 'failure' | 'gap' | 'slow'): TimedMonitor {
  const day = Array.from({ length: 8 }, (_, index) =>
    block((7 - index) * 3, issue === 'gap' ? Number(index === 7) : 36,
      issue === 'slow' && index === 5 ? 1640 : 88 + 4 * index + id))
  const week = Array.from({ length: 7 }, (_, index) => {
    const last = index === 6
    return block((6 - index) * 24, last && issue === 'gap' ? 1 : 288,
      last ? issue === 'slow' ? 1510 : issue === 'gap' ? 118 : 112 : 90 + 5 * index + id,
      issue === 'failure' && index === 2 ? 2 : 0)
  })
  const total = (rows: TimelineBucket[]) => rows.reduce((sum, b) => sum + b.checks, 0)
  const rate = (rows: TimelineBucket[]) =>
    Math.round(1000 * rows.reduce((sum, b) => sum + b.passed, 0) / total(rows)) / 10
  const last = day.at(-1)!.latest!
  return {
    id, name, state: 'up', host: null, open_incident: null, overdue: false,
    lastCheckedAt: last.checked_at, latency_ms: last.latency_ms,
    timeline_24h: day, timeline_7d: week,
    uptime_24h: rate(day), uptime_7d: rate(week),
    checks_24h: total(day), checks_7d: total(week),
    covered_slots_24h: total(day), covered_slots_7d: total(week),
  }
}

const monitors = [
  example(1, 'Depot API', 'failure'),
  example(2, 'Arrivals', 'gap'),
  example(3, 'Fare search', 'slow'),
]

export function ExampleWeek({ theme }: { theme: Theme }) {
  return (
    <>
      <section className="banner unknown" aria-label="Fictional monitoring example">
        <RailScene theme={theme} signal="caution" />
        <div className="intro">
          <p className="eyebrow">Case study · Fictional data</p>
          <h1>What can 100% uptime hide?</h1>
          <p>All three services passed every check in the last 24 hours. One was checked just once. Another got slower. Use the timeline to find both.</p>
        </div>
      </section>
      <Timeline monitors={monitors} history={{}} generatedAt={generatedAt} sample />
      <section className="case-notes" aria-labelledby="findings">
        <h2 id="findings">What the checks tell us</h2>
        <ol>
          <li><strong>Checks · Depot API</strong> Two requests failed earlier in the week. The next check passed. <a href="#simulate?scenario=outage&step=2&threshold=2">Replay the incident →</a></li>
          <li><strong>Coverage · Arrivals</strong> Only 1 of 288 periods had a check on the last day. We can confirm one success. The other 287 periods are unknown.</li>
          <li><strong>P95 latency · Fare search</strong> Switch to 24 hours. The slowest block reached 1,640 ms at the 95th percentile. Successful requests can still be slow.</li>
        </ol>
      </section>
      <StatusReport monitors={monitors} generatedAt={generatedAt} sample outdated={false} />
    </>
  )
}
