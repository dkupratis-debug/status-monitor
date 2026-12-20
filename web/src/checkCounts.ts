import type { CheckPage, StatusMonitor } from './types.ts'

const DAY_MS = 86_400_000
const SLOTS_PER_DAY = 24 * 60 / 5
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 2 })

/** A burst of checks can cover just one five-minute period. Only use the API's distinct count. */
export function checkCoverage(monitor: StatusMonitor, period: '24h' | '7d') {
  const slots = period === '24h' ? monitor.covered_slots_24h : monitor.covered_slots_7d
  const total = period === '24h' ? SLOTS_PER_DAY : SLOTS_PER_DAY * 7
  if (slots === undefined || !Number.isInteger(slots) || slots < 0 || slots > total) return null
  const checks = period === '24h' ? monitor.checks_24h : monitor.checks_7d
  if (checks !== undefined && (!Number.isSafeInteger(checks) || checks < slots ||
    (checks === 0) !== (slots === 0))) return null
  return {
    percent: percent.format(slots / total),
    ratio: slots.toLocaleString() + '/' + total.toLocaleString(),
  }
}

/** Older versions of /status return percentages without their denominators. */
export function withCheckCounts(monitor: StatusMonitor, page: CheckPage, generated: number): StatusMonitor {
  if (monitor.checks_24h !== undefined && monitor.checks_7d !== undefined) return monitor

  const { checks, limit, total } = page
  if (page.monitor_id !== monitor.id || page.offset !== 0 ||
    !Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(total) ||
    checks.length !== Math.min(limit, total)) return monitor

  const times = checks.map((check) => Date.parse(check.checked_at))
  const ids = new Set<number>()
  for (const [index, check] of checks.entries()) {
    if (!Number.isSafeInteger(check.id) || ids.has(check.id) || typeof check.ok !== 'boolean' ||
      typeof check.checked_at !== 'string' || !Number.isFinite(times[index]) ||
      (index > 0 && times[index] > times[index - 1])) return monitor
    ids.add(check.id)
  }

  // New checks can arrive between /status and the history request.
  const newest = times.find((time) => time <= generated)
  if (monitor.last_checked_at !== undefined) {
    const expected = monitor.last_checked_at === null ? undefined : Date.parse(monitor.last_checked_at)
    if (newest !== expected) return monitor
  }

  function count(days: number, uptime: number | null) {
    const start = generated - days * DAY_MS
    // The boundary is inclusive. A capped page ending exactly there may
    // have omitted more checks with that same timestamp.
    if (total > checks.length && times[times.length - 1] >= start) return undefined
    const rows = checks.filter((_, i) => times[i] >= start && times[i] <= generated)
    if (rows.length === 0) return uptime === null ? 0 : undefined
    if (uptime === null || !Number.isFinite(uptime) || uptime < 0 || uptime > 100) return undefined
    const percent = 100 * rows.filter((check) => check.ok).length / rows.length
    // Accept either tie direction when the API rounds to one decimal.
    return Math.abs(percent - uptime) <= 0.05 + 1e-9 ? rows.length : undefined
  }

  return {
    ...monitor,
    checks_24h: monitor.checks_24h ?? count(1, monitor.uptime_24h),
    checks_7d: monitor.checks_7d ?? count(7, monitor.uptime_7d),
  }
}
