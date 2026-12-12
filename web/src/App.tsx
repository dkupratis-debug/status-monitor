import { useEffect, useState } from 'react'
import { Admin } from './Admin.tsx'
import { fetchConfig, requestWithDeadline } from './api.ts'
import { CheckTrace } from './CheckTrace.tsx'
import { IncidentReplay } from './IncidentReplay.tsx'
import { Login } from './Login.tsx'
import { RailScene } from './RailScene.tsx'
import { Timeline } from './Timeline.tsx'
import { clearToken, readToken, saveToken } from './session.ts'
import type { CheckRow, Incident, MonitorState, PublicConfig } from './types.ts'
import { STATUS_TIMEOUT_MS, useDashboard, type TimedMonitor } from './useDashboard.ts'

type Overall = 'operational' | 'partial' | 'outage' | 'overdue' | 'unknown'
type MonitorCardState = MonitorState | 'overdue'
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
  now: number,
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

function CheckHistory({ checks, name }: { name: string; checks: CheckRow[] | null | undefined }) {
  if (checks === undefined) return <p className="muted">Loading check history.</p>
  if (checks === null) return <p className="muted">History unavailable.</p>
  if (checks.length === 0) return <p className="muted">No recent checks.</p>
  const succeeded = checks.filter((check) => check.ok).length
  return (
    <div className="history-block">
      <CheckTrace checks={checks} name={name} />
      <details className="log">
        <summary>
          <span>{succeeded} of {checks.length} recent checks succeeded.</span>
          <strong>Check log</strong>
        </summary>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Check log">
          <table>
            <caption>Newest first · Local time</caption>
            <thead><tr><th>Time</th><th>HTTP</th><th>Latency</th></tr></thead>
            <tbody>
              {checks.map((check) => (
                <tr key={check.id}>
                  <td>
                    <time dateTime={check.checked_at}>
                      {new Date(check.checked_at).toLocaleString(undefined, {
                        month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
                      })}
                    </time>
                  </td>
                  <td className={check.ok ? 'success' : 'failure'}>
                    {check.ok ? '✓' : '×'} {check.status_code ?? '—'}
                    <span className="visually-hidden">{check.ok ? 'Passed' : 'Failed'}</span>
                  </td>
                  <td>{check.latency_ms === null ? '—' : check.latency_ms + ' ms'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  )
}

function relativeAge(timestamp: string, now: number) {
  const minutes = Math.floor((now - Date.parse(timestamp)) / 60_000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return minutes + ' min ago'
  if (minutes < 1440) return Math.floor(minutes / 60) + ' hr ' + minutes % 60 + ' min ago'
  const days = Math.floor(minutes / 1440)
  return days === 1 ? '1 day ago' : days + ' days ago'
}

function SampleCount({ count }: { count?: number }) {
  if (count === undefined) return <span className="samples">Count unknown</span>
  return <span className="samples">{count.toLocaleString()} {count === 1 ? 'check' : 'checks'}</span>
}

function MonitorCard({
  monitor,
  checks,
  now,
}: {
  now: number
  monitor: TimedMonitor
  checks: CheckRow[] | null | undefined
}) {
  const cardState = monitor.overdue ? 'overdue' : monitor.state

  return (
    <article aria-label={monitor.name} className={`card state-${cardState}`}>
      <header className="card-header">
        <div><h2>{monitor.name}</h2><p className="host">{monitor.host ?? 'Host unavailable'}</p></div>
        <p className={`state ${cardState}`}>{STATE_LABEL[cardState]}</p>
      </header>
      <dl>
        <div>
          <dt>Last latency</dt>
          <dd>{formatLatency(monitor.latency_ms)}
            <span className="result-label">{monitor.state === 'up' ? 'Passed' : monitor.state === 'down' ? 'Failed' : 'Unverified'}</span>
          </dd>
        </div>
        <div>
          <dt>24h uptime</dt>
          <dd><span>{formatPercent(monitor.uptime_24h)}</span><SampleCount count={monitor.checks_24h} /></dd>
        </div>
        <div>
          <dt>7d uptime</dt>
          <dd><span>{formatPercent(monitor.uptime_7d)}</span><SampleCount count={monitor.checks_7d} /></dd>
        </div>
        <div className="last-check">
          <dt>Last checked</dt>
          <dd>
            {monitor.lastCheckedAt === null ? (
              checks === null && monitor.last_checked_at === undefined
                ? 'Check time unavailable'
                : 'No checks yet'
            ) : (
              <>
                <strong>{relativeAge(monitor.lastCheckedAt, now)}</strong>
                <time dateTime={monitor.lastCheckedAt}>
                  {new Date(monitor.lastCheckedAt).toLocaleString()}
                </time>
              </>
            )}
          </dd>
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
      <CheckHistory checks={checks} name={monitor.name} />
    </article>
  )
}

function IncidentList({
  now,
  incidents,
  empty,
}: {
  now: number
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
            Duration {formatDuration(incident.started_at, incident.resolved_at, now)}.
          </p>
        </li>
      ))}
    </ul>
  )
}

function Loading() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000)
    return () => clearInterval(timer)
  }, [])
  return (
    <>
      <h1 role="status">Loading status</h1>
      <p>See which sites responded, how fast they were and when each was last checked.</p>
      <p className="waiting">
        <span aria-hidden="true">{seconds}s</span>
        The first load can take a minute. Try the simulation below while you wait.
      </p>
    </>
  )
}

function Summary({ monitors, now }: { monitors: TimedMonitor[]; now: number }) {
  if (monitors.length === 0) {
    return <h1 role="status">No monitors are enabled.</h1>
  }
  const state = overallState(monitors)
  const stale = monitors.filter((monitor) => monitor.overdue).length
  const newest = monitors.reduce<string | null>((latest, { lastCheckedAt }) => {
    if (!lastCheckedAt || (latest && Date.parse(lastCheckedAt) <= Date.parse(latest))) return latest
    return lastCheckedAt
  }, null)
  const unknown = monitors.some((monitor) => monitor.state === 'unknown')
  const down = monitors.filter((monitor) => !monitor.overdue && monitor.state === 'down').length
  return (
    <div role="status">
      <h1>{OVERALL_LABEL[state]}</h1>
      {down > 0 && <p>{down === 1 ? 'One service' : down + ' services'} failed the latest check.</p>}
      {stale === monitors.length && newest ? (
        <p>
          The last check ran <strong>{relativeAge(newest, now)}</strong>. After 15 minutes
          without a check, availability is unknown. <a href="https://github.com/dkupratis-debug/status-monitor/actions/workflows/run-checks.yml">View check runs ↗</a>
        </p>
      ) : stale > 0 ? (
        <p>{stale} of {monitors.length} services have no result from the past 15 minutes.</p>
      ) : null}
      {unknown && <p>Some services have no verified check time yet.</p>}
      {state === 'operational' && <p>Every monitored service passed its latest check.</p>}
    </div>
  )
}

function Dashboard({ demo }: { demo: boolean }) {
  const [timeline, setTimeline] = useState(false)
  const { page, monitors, now, refresh, busy, error } = useDashboard()
  const state = error ? 'error' : page === null ? 'loading'
    : monitors.length ? overallState(monitors) : 'unknown'

  return (
    <>
      <section className={'banner ' + state} aria-label="Service status">
        <RailScene />
        <div className="intro">
          <p className="eyebrow">{demo ? 'Status · Demo' : 'Service status'}</p>
          {error ? (
            <>
              <h1>{page ? 'Showing older results' : 'Status unavailable'}</h1>
              <p role="alert">{page ? 'Refresh failed. The results below are from the previous snapshot.' : error}</p>
              <button className="retry" onClick={refresh}>Retry</button>
            </>
          ) : page ? <Summary monitors={monitors} now={now} /> : <Loading />}
          {page && (
            <p className="as-of">
              Snapshot{' '}
              <time dateTime={page.status.generated_at}>
                {new Date(page.status.generated_at).toLocaleString(undefined, {
                  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit',
                })}
              </time>
              {' '}{!error && <span className="request-time">API read {page.requestMs < 1000
                ? page.requestMs + ' ms' : (page.requestMs / 1000).toFixed(1) + ' s'}</span>}
            </p>
          )}
        </div>
      </section>
      <IncidentReplay waiting={!page} />
      {page && (
        <>
          <div className="toolbar">
            <div>
              <h2>Monitored services <span>{monitors.length}</span></h2>
              <p>{timeline
                ? 'Compare when services were checked. Refresh reads saved results only.'
                : 'Uptime is the share of checks that passed. Drag across a chart or use the arrow keys to inspect a check.'}</p>
            </div>
            <div className="view-actions">
              {monitors.length > 0 && (
                <div className="choice" role="group" aria-label="Service view">
                  <button aria-pressed={!timeline} onClick={() => setTimeline(false)}>Cards</button>
                  <button aria-pressed={timeline} onClick={() => setTimeline(true)}>Timeline</button>
                </div>
              )}
              {!error && (
                <button className="refresh" title="Read saved results without running checks" disabled={busy} onClick={refresh}>
                  <svg aria-hidden="true" viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M20 11a8 8 0 1 0-1 5M20 4v7h-7" />
                  </svg>
                  {busy ? 'Refreshing…' : 'Refresh'}
                </button>
              )}
            </div>
          </div>
          {monitors.length > 0 && (timeline ? (
            page.detailsPending ? <p className="muted">Loading timeline…</p> : (
              <Timeline monitors={monitors} history={page.history} generatedAt={page.status.generated_at} />
            )
          ) : (
            <section className="cards" aria-label="Monitors">
              {monitors.map((monitor) => (
                <MonitorCard
                  key={monitor.id}
                  monitor={monitor}
                  now={now}
                  checks={page.detailsPending ? undefined : page.history[monitor.id] ?? null}
                />
              ))}
            </section>
          ))}
          {page.detailsPending ? (
            <p className="muted" role="status">Loading incident history.</p>
          ) : !page.active && !page.resolved ? (
            <p className="error-note" role="alert">Incident history could not load.</p>
          ) : (
            <div className="incident-grid">
              <section aria-labelledby="active-incidents">
                <h2 id="active-incidents">Active incidents</h2>
                {page.active
                  ? <IncidentList now={now} incidents={page.active} empty="No active incidents." />
                  : <p role="alert">Active incidents could not load.</p>}
              </section>
              <section aria-labelledby="resolved-incidents">
                <h2 id="resolved-incidents">Resolved incidents</h2>
                {page.resolved
                  ? <IncidentList now={now} incidents={page.resolved} empty="No resolved incidents." />
                  : <p role="alert">Resolved incidents could not load.</p>}
              </section>
            </div>
          )}
        </>
      )}
    </>
  )
}

export function App() {
  const [config, setConfig] = useState<PublicConfig | null>(null)
  const [view, setView] = useState<'status' | 'admin'>('status')
  const [token, setToken] = useState<string | null>(() => readToken())

  useEffect(() => {
    if (config) return
    const controller = new AbortController()
    requestWithDeadline(controller.signal, STATUS_TIMEOUT_MS, fetchConfig)
      .then((body) => {
        if (!controller.signal.aborted && typeof body.demo_mode === 'boolean') {
          setConfig(body)
        }
      })
      .catch(() => undefined)
    return () => {
      controller.abort()
    }
  }, [config, view])

  return (
    <main>
      <header className="page-header">
        <div className="brand">
          <img width="34" height="34" src={import.meta.env.BASE_URL + 'favicon.svg'} alt="" />
          Status Monitor
        </div>
        <nav className="nav" aria-label="Dashboard views">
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
        </nav>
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
      {view === 'status' && <Dashboard demo={config?.demo_mode === true} />}
      <footer>
        <span>David Kupratis</span>
        <a href="https://github.com/dkupratis-debug/status-monitor/actions/workflows/run-checks.yml">Check runs ↗</a>
        <a href="https://github.com/dkupratis-debug/status-monitor">Source code ↗</a>
        <a href="https://dkupratis-debug.github.io/">Portfolio ↗</a>
      </footer>
    </main>
  )
}
