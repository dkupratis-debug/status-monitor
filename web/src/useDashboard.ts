import { useEffect, useState } from 'react'
import {
  fetchIncidents,
  fetchRecentChecks,
  fetchStatus,
  requestWithDeadline,
} from './api.ts'
import { withCheckCounts } from './checkCounts.ts'
import type { CheckRow, Incident, StatusMonitor, StatusResponse } from './types.ts'

export type TimedMonitor = StatusMonitor & {
  lastCheckedAt: string | null
  overdue: boolean
}

// Allow ten minutes of delay beyond the intended five-minute cadence.
const OVERDUE_AFTER_MS = 15 * 60 * 1000
export const STATUS_TIMEOUT_MS = 60_000
const DETAILS_TIMEOUT_MS = 10_000

type Snapshot = {
  status: StatusResponse
  receivedAt: number
  requestMs: number
  detailsPending: boolean
  history: Record<number, CheckRow[] | null>
  active: Incident[] | null
  resolved: Incident[] | null
}

function timedMonitors({ status, history }: Snapshot, now: number): TimedMonitor[] {
  const generated = Date.parse(status.generated_at)
  return status.monitors.map((monitor) => {
    // Older API versions supplied check times only in the history response.
    const timestamp = monitor.last_checked_at === undefined
      ? history[monitor.id]?.[0]?.checked_at
      : monitor.last_checked_at
    const lastCheckedAt = timestamp && Date.parse(timestamp) <= generated ? timestamp : null
    return {
      ...monitor,
      state: lastCheckedAt === null ? 'unknown' : monitor.state,
      lastCheckedAt,
      overdue: lastCheckedAt !== null && now - Date.parse(lastCheckedAt) >= OVERDUE_AFTER_MS,
    }
  })
}

// Anchor freshness to server time, even if the visitor's clock is wrong.
// No network polling. Wake on the minute or the next overdue boundary.
function useObservationTime(page: Snapshot | null) {
  const [tick, setTick] = useState(0)
  const now = page
    ? Date.parse(page.status.generated_at) + Math.max(0, tick - page.receivedAt)
    : 0

  useEffect(() => {
    if (!page) return
    const update = () => setTick(Date.now())
    const current = Date.parse(page.status.generated_at) + Math.max(0, Date.now() - page.receivedAt)
    const next = timedMonitors(page, now).reduce((delay, monitor) => {
      if (!monitor.lastCheckedAt || monitor.overdue) return delay
      return Math.min(delay, Date.parse(monitor.lastCheckedAt) + OVERDUE_AFTER_MS - current)
    }, 60_000)
    const timer = setTimeout(update, Math.max(0, next))
    document.addEventListener('visibilitychange', update)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [page, now])
  return now
}

export function useDashboard() {
  const [page, setPage] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [attempt, setAttempt] = useState(0)

  function refresh() {
    if (busy) return
    setError(null)
    setBusy(true)
    setAttempt((value) => value + 1)
  }

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let startupRefresh: ReturnType<typeof setTimeout> | undefined

    async function load() {
      try {
        const started = performance.now()
        const status = await requestWithDeadline(signal, STATUS_TIMEOUT_MS, fetchStatus)
        if (signal.aborted) return
        const generated = Date.parse(status.generated_at)
        if (!Number.isFinite(generated) || !Array.isArray(status.monitors)) {
          throw new Error('Invalid snapshot')
        }
        const snapshot: Snapshot = {
          status,
          receivedAt: Date.now(),
          requestMs: Math.round(performance.now() - started),
          detailsPending: true,
          history: {},
          active: null,
          resolved: null,
        }
        if (status.monitors.every((monitor) => monitor.last_checked_at !== undefined)) {
          setPage(snapshot)
        }
        const pages = Promise.all(
          status.monitors.map(async (monitor) => {
            try {
              const recent = await requestWithDeadline(
                signal, DETAILS_TIMEOUT_MS, (child) => fetchRecentChecks(monitor.id, child),
              )
              // Counts and displayed history must describe the requested monitor.
              if (recent.monitor_id !== monitor.id) throw new Error('Mismatched check history')
              // A newer check may have landed between these two API calls.
              const checks = recent.checks.filter((check) => Date.parse(check.checked_at) <= generated)
              return { monitor: withCheckCounts(monitor, recent, generated), checks }
            } catch {
              return { monitor, checks: null }
            }
          }),
        )
        async function incidents(state: 'open' | 'resolved', limit: number) {
          try {
            const result = await requestWithDeadline(signal, DETAILS_TIMEOUT_MS, child =>
              fetchIncidents('state=' + state + '&limit=' + limit, child),
            )
            if (!Array.isArray(result.incidents)) return null
            return result.incidents.filter(incident => incident.state === state)
          } catch {
            return null
          }
        }

        const [results, active, resolved] = await Promise.all([
          pages, incidents('open', 100), incidents('resolved', 20),
        ])
        const history = Object.fromEntries(results.map(({ monitor, checks }) => [monitor.id, checks]))
        if (!signal.aborted) {
          const monitors = results.map(({ monitor }) => monitor)
          const loaded = { ...snapshot, status: { ...status, monitors }, detailsPending: false, history, active, resolved }
          setPage(loaded)
          // The first snapshot can race the API's startup check. Re-read once,
          // keeping the saved results visible and never requesting a probe.
          if (attempt === 0 && timedMonitors(loaded, generated).some(m => !m.lastCheckedAt || m.overdue)) {
            startupRefresh = setTimeout(() => {
              setBusy(true)
              setAttempt(1)
            }, 15_000)
          }
        }
      } catch (reason) {
        if (signal.aborted) return
        setError(
          reason instanceof DOMException && reason.name === 'TimeoutError'
            ? 'Loading status took too long. The service may be starting up.'
            : 'The status page could not load.',
        )
      } finally {
        if (!signal.aborted) setBusy(false)
      }
    }

    void load()
    return () => {
      controller.abort()
      clearTimeout(startupRefresh)
    }
  }, [attempt])

  const now = useObservationTime(page)
  const monitors = page ? timedMonitors(page, now) : []
  return { page, monitors, now, busy, error, refresh }
}
