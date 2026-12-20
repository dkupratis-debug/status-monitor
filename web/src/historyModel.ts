import type { CheckRow, Observation, StatusMonitor } from './types.ts'
import type { TimedMonitor } from './useDashboard.ts'

export type Period = '24h' | '7d'
const PERIODS = {
  '24h': { blocks: 8, slots: 36 },
  '7d': { blocks: 7, slots: 288 },
}

function validReading(value: Observation | null, expected: boolean) {
  if (!expected) return value === null
  return value != null && Number.isFinite(Date.parse(value.checked_at)) &&
    typeof value.ok === 'boolean' && (value.status_code === null || Number.isInteger(value.status_code)) &&
    (value.latency_ms === null || (Number.isSafeInteger(value.latency_ms) && value.latency_ms >= 0))
}

/** Never combine a truncated set of buckets with full-window counts. */
export function fullTimeline(monitor: StatusMonitor, period: Period, end: number) {
  const buckets = period === '24h' ? monitor.timeline_24h : monitor.timeline_7d
  const { blocks, slots } = PERIODS[period]
  if (!Number.isFinite(end) || !Array.isArray(buckets) || buckets.length !== blocks) return null
  const size = slots * 300_000
  function inBlock(reading: Observation | null, index: number) {
    if (!reading) return true
    const age = end - Date.parse(reading.checked_at)
    if (age < 0 || age > blocks * size) return false
    const position = Math.max(0, blocks - 1 - Math.floor(age / size))
    // Server timestamps retain microseconds; Date.parse truncates them. At an
    // exact millisecond boundary, a check can belong to the next newer block.
    return position === index || (age > 0 && age < blocks * size &&
      age % size === 0 && position + 1 === index)
  }
  let count = 0, passed = 0, covered = 0
  for (const [index, b] of buckets.entries()) {
    if (!b || ![b.checks, b.passed, b.covered_slots].every(n => Number.isSafeInteger(n) && n >= 0) ||
      b.passed > b.checks || b.covered_slots > Math.min(slots, b.checks) ||
      (b.covered_slots === 0) !== (b.checks === 0) ||
      (b.p95_ms !== null && (!Number.isSafeInteger(b.p95_ms) || b.p95_ms < 0 || !b.checks)) ||
      !validReading(b.latest, b.checks > 0) || !validReading(b.latest_failure, b.passed < b.checks) ||
      b.latest_failure?.ok || (b.latest?.ok === false && !b.latest_failure) ||
      (b.latest?.ok === true && b.passed === 0) ||
      !inBlock(b.latest, index) || !inBlock(b.latest_failure, index) ||
      (b.latest && b.latest_failure && Date.parse(b.latest_failure.checked_at) > Date.parse(b.latest.checked_at))) return null
    count += b.checks
    passed += b.passed
    covered += b.covered_slots
  }
  const total = period === '24h' ? monitor.checks_24h : monitor.checks_7d
  const coverage = period === '24h' ? monitor.covered_slots_24h : monitor.covered_slots_7d
  const uptime = period === '24h' ? monitor.uptime_24h : monitor.uptime_7d
  if (total !== count || coverage !== covered) return null
  if (count ? typeof uptime !== 'number' || !Number.isFinite(uptime) || uptime < 0 || uptime > 100 ||
    Math.abs(passed * 100 / count - uptime) > .05 + 1e-9 : uptime !== null) return null
  return { buckets, passed }
}

// Older APIs expose only the latest 24 rows. Never infer coverage or p95 from a partial log.
function recentBuckets(checks: CheckRow[], end: number, blocks: number, size: number) {
  const rows = Array.from({ length: blocks }, (): CheckRow[] => [])
  for (const check of checks) {
    const age = end - Date.parse(check.checked_at)
    if (age >= 0 && age <= blocks * size) {
      rows[Math.max(0, blocks - 1 - Math.floor(age / size))].push(check)
    }
  }
  return rows.map(records => ({
    checks: records.length, passed: records.filter(c => c.ok).length,
    latest: records[0] ?? null, latest_failure: records.find(c => !c.ok) ?? null,
    covered_slots: null, p95_ms: null,
  }))
}

export function makeRow(monitor: TimedMonitor, checks: CheckRow[] | null | undefined, end: number, period: Period) {
  const { blocks, slots: capacity } = PERIODS[period]
  const size = capacity * 300_000
  const expected = period === '24h' ? monitor.checks_24h : monitor.checks_7d
  const full = fullTimeline(monitor, period, end)
  const buckets = full?.buckets ?? recentBuckets(checks ?? [], end, blocks, size)
  const complete = !!full || (checks != null && expected === buckets.reduce((sum, b) => sum + b.checks, 0))
  const slots = buckets.map((bucket, index) => {
    const from = end - (blocks - index) * size
    const state = bucket.passed < bucket.checks ? 'failed' : bucket.checks ? 'passed' : complete ? 'empty' : 'missing'
    const label = bucket.checks ? bucket.passed + ' of ' + bucket.checks + ' passed'
      : complete ? 'No checks recorded' : 'No data in this log'
    return { ...bucket, index, from, to: from + size, capacity, state, label }
  })
  return { monitor, slots, complete, available: !!full || checks != null, aggregated: !!full }
}

export type HistoryRow = ReturnType<typeof makeRow>
export type Slot = HistoryRow['slots'][number]

export function reportName(m: StatusMonitor) {
  return /^[\p{L}\p{N}_][\p{L}\p{N} ()_-]*$/u.test(m.name) ? m.name : 'Monitor #' + m.id
}

/** CSV has fixed fields only. No URLs, raw errors, notes or spreadsheet formulas. */
export function historyCsv(rows: HistoryRow[], sample: boolean) {
  if (!rows.length || !rows.every(row => row.aggregated && Number.isSafeInteger(row.monitor.id))) return null
  const lines = [
    'source,monitor_id,service,start_utc,end_utc,checks,passed,failed,covered_slots,total_slots,p95_ms,last_failure_utc,http_status',
  ]
  for (const { monitor, slots } of rows) {
    for (const slot of slots) {
      const failure = slot.latest_failure
      lines.push([
        sample ? 'fictional' : 'snapshot', monitor.id, reportName(monitor),
        new Date(slot.from).toISOString(), new Date(slot.to).toISOString(),
        slot.checks, slot.passed, slot.checks - slot.passed, slot.covered_slots,
        slot.capacity, slot.p95_ms, failure && new Date(failure.checked_at).toISOString(), failure?.status_code,
      ].join(','))
    }
  }
  return lines.join('\r\n') + '\r\n'
}
