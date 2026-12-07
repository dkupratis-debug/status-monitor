import { useEffect, useState } from 'react'
import { Admin } from './Admin.tsx'
import { fetchConfig, fetchIncidents, fetchRecentChecks, fetchStatus } from './api.ts'
import { Login } from './Login.tsx'
import { clearToken, readToken, saveToken } from './session.ts'
import type {
  CheckRow,
  Incident,
  MonitorState,
  PublicConfig,
  StatusMonitor,
} from './types.ts'

type Overall = 'operational' | 'partial' | 'outage' | 'overdue' | 'unknown'
type MonitorCardState = MonitorState | 'overdue'
type TimedMonitor = StatusMonitor & {
  lastCheckedAt: string | null
  overdue: boolean
}

// The scheduled workflow runs every five minutes. Allow ten minutes of delay.
const OVERDUE_AFTER_MS = 15 * 60 * 1000

const STATE_LABEL: Record<MonitorCardState, string> = {
  up: 'Up',
  down: 'Down',
  overdue: 'Check overdue',
  unknown: 'Unknown',
}

const OVERALL_LABEL: Record<Overall, string> = {
  operational: 'All systems operational',
  partial: 'Partial outage',
  outage: 'All systems down',
  overdue: 'Checks overdue',
  unknown: 'Status unknown',
}

function overallState(monitors: TimedMonitor[]): Overall {
  const down = monitors.filter((monitor) => !monitor.overdue && monitor.state === 'down').length
  const up = monitors.filter((monitor) => !monitor.overdue && monitor.state === 'up').length
  if (down === monitors.length) {
    return 'outage'
  }
  if (down > 0) {
    return 'partial'
  }
  if (up === monitors.length) {
    return 'operational'
  }
  if (monitors.some((monitor) => monitor.overdue)) {
    return 'overdue'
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
  monitor: TimedMonitor
  checks: CheckRow[] | null
}) {
  const cardState = monitor.overdue ? 'overdue' : monitor.state

  return (
    <article className={`card state-${cardState}`}>
      <header className="card-header">
        <h2>{monitor.name}</h2>
        <p className={`state ${cardState}`}>{STATE_LABEL[cardState]}</p>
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
        <div className="last-check">
          <dt>Last checked</dt>
          <dd>
            {monitor.lastCheckedAt === null ? (
              checks === null && monitor.last_checked_at === undefined
                ? 'Check time unavailable'
                : 'No checks yet'
            ) : (
              <time dateTime={monitor.lastCheckedAt}>
                {new Date(monitor.lastCheckedAt).toLocaleString()}
              </time>
            )}
          </dd>
        </div>
      </dl>
      {monitor.overdue ? (
        <p className="last-result">Last recorded result {STATE_LABEL[monitor.state]}.</p>
      ) : null}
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
  monitors: TimedMonitor[]
  generatedAt: string
  history: Record<number, CheckRow[] | null>
  active: Incident[]
  recent: Incident[]
  incidentError: boolean
}

export function App() {
  const [page, setPage] = useState<LoadedPage | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [config, setConfig] = useState<PublicConfig | null>(null)
  const [view, setView] = useState<'status' | 'admin'>('status')
  const [token, setToken] = useState<string | null>(() => readToken())

  useEffect(() => {
    const controller = new AbortController()
    fetchConfig(controller.signal)
      .then((body) => {
        if (!controller.signal.aborted && body.demo_mode === true) {
          setConfig(body)
        }
      })
      .catch(() => undefined)
    return () => {
      controller.abort()
    }
  }, [])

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
          const history = Object.fromEntries(pages)
          const generated = Date.parse(status.generated_at)
          setPage({
            monitors: status.monitors.map((monitor) => {
              const lastCheckedAt =
                monitor.last_checked_at === undefined
                  ? history[monitor.id]?.find(
                      (check) => Date.parse(check.checked_at) <= generated,
                    )?.checked_at ?? null
                  : monitor.last_checked_at
              return {
                ...monitor,
                lastCheckedAt,
                overdue:
                  lastCheckedAt !== null
                  && generated - Date.parse(lastCheckedAt) >= OVERDUE_AFTER_MS,
              }
            }),
            generatedAt: status.generated_at,
            history,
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
        <p className="eyebrow">{config?.demo_mode ? 'Status · Demo' : 'Status'}</p>
        <h1>Service status</h1>
        <p className="intro">
          Enabled monitors, their latest check, and uptime from stored results.
        </p>
        <p className="nav">
          <button
            type="button"
            aria-pressed={view === 'status'}
            onClick={() => setView('status')}
          >
            Status
          </button>
          <button
            type="button"
            aria-pressed={view === 'admin'}
            onClick={() => setView('admin')}
          >
            Admin
          </button>
          {token === null ? null : (
            <button
              type="button"
              onClick={() => {
                clearToken()
                setToken(null)
                setView('status')
              }}
            >
              Log out
            </button>
          )}
        </p>
      </header>
      {view === 'admin' && config?.demo_mode ? (
        <p className="banner demo" role="status">
          Demo mode. Log in as {config.demo_email} / {config.demo_password}. At most{' '}
          {config.monitor_cap} monitors. New URLs must match{' '}
          {config.host_allowlist.length === 0
            ? 'the host allowlist, which is empty'
            : config.host_allowlist.join(', ')}
          . Seeded monitors cannot be deleted or have their URL changed. Enable, disable,
          rename, and interval changes are still allowed. Running the seed command again
          restores the demo password and any missing seeded monitors. It does not remove
          monitors you added.
        </p>
      ) : null}
      {view === 'admin' ? (
        token === null ? (
          <Login
            onSuccess={(next) => {
              saveToken(next)
              setToken(next)
            }}
          />
        ) : (
          <Admin token={token} />
        )
      ) : null}
      {view === 'admin' ? null : error !== null ? (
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
            <div className={`banner ${summary}`} role="status">
              <p>{summary === null ? '' : OVERALL_LABEL[summary]}</p>
              <p className="status-as-of">
                As of{' '}
                <time dateTime={page.generatedAt}>
                  {new Date(page.generatedAt).toLocaleString()}
                </time>
              </p>
            </div>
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
