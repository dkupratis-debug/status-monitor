import { useEffect, useState } from 'react'
import { fetchIncidents, fetchRecentChecks, fetchStatus } from './api.ts'
import type { CheckRow, Incident, MonitorState, StatusMonitor } from './types.ts'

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

function formatDuration(
  startedAt: string,
  resolvedAt: string | null,
  now = Date.now(),
): string {
  const start = Date.parse(startedAt)
  const end = resolvedAt === null ? now : Date.parse(resolvedAt)
  const minutes = Math.max(0, Math.round((end - start) / 60000))
  if (minutes < 1) {
    return 'Less than a minute'
  }
  if (minutes < 60) {
    return minutes === 1 ? '1 minute' : `${minutes} minutes`
  }
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  const hourLabel = hours === 1 ? '1 hour' : `${hours} hours`
  if (rest === 0) {
    return hourLabel
  }
  const minuteLabel = rest === 1 ? '1 minute' : `${rest} minutes`
  return `${hourLabel} ${minuteLabel}`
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
      {monitor.open_incident !== null ? (
        <p>
          Incident open since{' '}
          <time dateTime={monitor.open_incident.started_at}>
            {new Date(monitor.open_incident.started_at).toLocaleString()}
          </time>
          .
        </p>
      ) : null}
      <HistoryBar checks={checks} />
    </article>
  )
}

function IncidentList({
  incidents,
  empty,
}: {
  incidents: Incident[]
  empty: string
}) {
  if (incidents.length === 0) {
    return <p>{empty}</p>
  }
  return (
    <ul className="incidents">
      {incidents.map((incident) => (
        <li key={incident.id}>
          <p>
            <strong>{incident.monitor_name}</strong>
            {incident.host === null ? null : <span> {incident.host}</span>}
          </p>
          <p>
            Started{' '}
            <time dateTime={incident.started_at}>
              {new Date(incident.started_at).toLocaleString()}
            </time>
            {incident.resolved_at === null ? (
              <span>. Ongoing.</span>
            ) : (
              <>
                . Ended{' '}
                <time dateTime={incident.resolved_at}>
                  {new Date(incident.resolved_at).toLocaleString()}
                </time>
                .
              </>
            )}{' '}
            Duration {formatDuration(incident.started_at, incident.resolved_at)}.
          </p>
        </li>
      ))}
    </ul>
  )
}

type LoadedPage = {
  monitors: StatusMonitor[]
  history: Record<number, CheckRow[] | null>
  active: Incident[]
  recent: Incident[]
  incidentError: boolean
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
        let active: Incident[] = []
        let recentIncidents: Incident[] = []
        let incidentError = false
        try {
          const [openPage, recentPage] = await Promise.all([
            fetchIncidents('state=open&limit=100', controller.signal),
            fetchIncidents('limit=20', controller.signal),
          ])
          if (
            !Array.isArray(openPage.incidents) ||
            !Array.isArray(recentPage.incidents)
          ) {
            throw new Error('Incident response was not a list')
          }
          active = openPage.incidents
          recentIncidents = recentPage.incidents
        } catch (reason) {
          if (controller.signal.aborted) {
            throw reason
          }
          incidentError = true
        }
        if (!controller.signal.aborted) {
          setPage({
            monitors: status.monitors,
            history: Object.fromEntries(pages),
            active,
            recent: recentIncidents,
            incidentError,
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
      ) : (
        <>
          {page.monitors.length === 0 ? (
            <p className="banner empty" role="status">
              No monitors are enabled.
            </p>
          ) : (
            <p className={`banner ${summary}`} role="status">
              {summary === null ? '' : OVERALL_LABEL[summary]}
            </p>
          )}
          {page.incidentError ? (
            <p className="banner error" role="alert">
              Incident history could not load.
            </p>
          ) : (
            <>
              <section aria-labelledby="active-incidents">
                <h2 id="active-incidents">Active incidents</h2>
                <IncidentList incidents={page.active} empty="No active incidents." />
              </section>
              <section aria-labelledby="recent-incidents">
                <h2 id="recent-incidents">Recent incidents</h2>
                <IncidentList incidents={page.recent} empty="No incidents yet." />
              </section>
            </>
          )}
          {page.monitors.length === 0 ? null : (
            <section className="cards" aria-label="Monitors">
              {page.monitors.map((monitor) => (
                <MonitorCard
                  key={monitor.id}
                  monitor={monitor}
                  checks={page.history[monitor.id] ?? null}
                />
              ))}
            </section>
          )}
        </>
      )}
    </main>
  )
}
