import { useEffect, useState } from 'react'
import { fetchRecentChecks, fetchStatus } from './api.ts'
import type { CheckRow, MonitorState, StatusMonitor } from './types.ts'

type Overall = 'operational' | 'partial' | 'outage' | 'unknown'

const STATE_LABEL: Record<MonitorState, string> = {
  up: 'Up',
  down: 'Down',
  unknown: 'Unknown',
}

const OVERALL_LABEL: Record<Overall, string> = {
  operational: 'All systems operational',
  partial: 'Partial outage',
  outage: 'All systems down',
  unknown: 'Status unknown',
}

function overallState(monitors: StatusMonitor[]): Overall {
  const down = monitors.filter((monitor) => monitor.state === 'down').length
  const up = monitors.filter((monitor) => monitor.state === 'up').length
  if (down === monitors.length) {
    return 'outage'
  }
  if (down > 0) {
    return 'partial'
  }
  if (up === monitors.length) {
    return 'operational'
  }
  return 'unknown'
}

function formatPercent(value: number | null): string {
  if (value === null) {
    return 'No data'
  }
  return `${value.toFixed(1)}%`
}

function formatLatency(value: number | null): string {
  if (value === null) {
    return 'No data'
  }
  return `${value} ms`
}

function checkLabel(check: CheckRow): string {
  const when = new Date(check.checked_at).toLocaleString()
  return check.ok ? `Up, ${when}` : `Down, ${when}`
}

function HistoryBar({ checks }: { checks: CheckRow[] | null }) {
  if (checks === null) {
    return <p className="muted">History unavailable.</p>
  }
  if (checks.length === 0) {
    return <p className="muted">No recent checks.</p>
  }
  const oldestFirst = [...checks].reverse()
  const succeeded = oldestFirst.filter((check) => check.ok).length
  return (
    <div className="history-block">
      <p className="history-summary">
        {succeeded} of {oldestFirst.length} recent checks succeeded.
      </p>
      <ol className="history" aria-label="Recent checks, oldest first">
        {oldestFirst.map((check) => (
          <li key={check.id}>
            <span className={check.ok ? 'tick up' : 'tick down'}>
              <span className="visually-hidden">{checkLabel(check)}</span>
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function MonitorCard({
  monitor,
  checks,
}: {
  monitor: StatusMonitor
  checks: CheckRow[] | null
}) {
  return (
    <article className={`card state-${monitor.state}`}>
      <header className="card-header">
        <h2>{monitor.name}</h2>
        <p className={`state ${monitor.state}`}>{STATE_LABEL[monitor.state]}</p>
      </header>
      <p className="host">{monitor.host ?? 'Host unavailable'}</p>
      <dl>
        <div>
          <dt>Latency</dt>
          <dd>{formatLatency(monitor.latency_ms)}</dd>
        </div>
        <div>
          <dt>Uptime, 24 hours</dt>
          <dd>{formatPercent(monitor.uptime_24h)}</dd>
        </div>
        <div>
          <dt>Uptime, 7 days</dt>
          <dd>{formatPercent(monitor.uptime_7d)}</dd>
        </div>
      </dl>
      <HistoryBar checks={checks} />
    </article>
  )
}

type LoadedPage = {
  monitors: StatusMonitor[]
  history: Record<number, CheckRow[] | null>
}

export function App() {
  const [page, setPage] = useState<LoadedPage | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const status = await fetchStatus(controller.signal)
        const pages = await Promise.all(
          status.monitors.map(async (monitor) => {
            try {
              const recent = await fetchRecentChecks(monitor.id, controller.signal)
              return [monitor.id, recent.checks] as const
            } catch (reason) {
              if (controller.signal.aborted) {
                throw reason
              }
              return [monitor.id, null] as const
            }
          }),
        )
        if (!controller.signal.aborted) {
          setPage({
            monitors: status.monitors,
            history: Object.fromEntries(pages),
          })
        }
      } catch (reason) {
        if (controller.signal.aborted) {
          return
        }
        if (reason instanceof DOMException && reason.name === 'AbortError') {
          return
        }
        setError('The status page could not load.')
      }
    }

    void load()
    return () => {
      controller.abort()
    }
  }, [])

  const summary = page === null || page.monitors.length === 0 ? null : overallState(page.monitors)

  return (
    <main>
      <header className="page-header">
        <p className="eyebrow">Status</p>
        <h1>Service status</h1>
        <p className="intro">
          Enabled monitors, their latest check, and uptime from stored results.
        </p>
      </header>
      {error !== null ? (
        <p className="banner error" role="alert">
          {error}
        </p>
      ) : page === null ? (
        <p className="banner loading" role="status">
          Loading status
        </p>
      ) : page.monitors.length === 0 ? (
        <p className="banner empty" role="status">
          No monitors are enabled.
        </p>
      ) : (
        <>
          <p className={`banner ${summary}`} role="status">
            {summary === null ? '' : OVERALL_LABEL[summary]}
          </p>
          <section className="cards" aria-label="Monitors">
            {page.monitors.map((monitor) => (
              <MonitorCard
                key={monitor.id}
                monitor={monitor}
                checks={page.history[monitor.id] ?? null}
              />
            ))}
          </section>
        </>
      )}
    </main>
  )
}
