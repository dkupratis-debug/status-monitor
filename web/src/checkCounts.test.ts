import { expect, test } from 'vitest'
import { checkCoverage, withCheckCounts } from './checkCounts.ts'
import type { CheckPage, StatusMonitor } from './types.ts'

const generated = Date.parse('2026-12-11T16:00:00Z')
const monitor: StatusMonitor = {
  id: 1, name: 'API', host: 'example.com', state: 'up', latency_ms: 40,
  last_checked_at: new Date(generated).toISOString(), open_incident: null,
  uptime_24h: 100, uptime_7d: 100,
}

function page(hoursAgo: number[], total = hoursAgo.length): CheckPage {
  return {
    monitor_id: 1, offset: 0, total, limit: 24,
    checks: hoursAgo.map((hours, i) => ({
      id: hoursAgo.length - i, ok: true, latency_ms: 40, status_code: 200,
      checked_at: new Date(generated - hours * 3_600_000).toISOString(),
    })),
  }
}

test('coverage distinguishes unobserved, sparse and fully sampled windows', () => {
  const coverage = (slots: number) => checkCoverage({ ...monitor, covered_slots_7d: slots }, '7d')
  expect(coverage(0)?.percent).toBe('0%')
  expect(coverage(1)?.percent).toBe('0.05%')
  expect(coverage(2015)?.percent).toBe('99.95%')
  expect(coverage(2016)?.percent).toBe('100%')
  expect(coverage(2017)).toBeNull()
  expect(coverage(-1)).toBeNull()
  expect(coverage(0.5)).toBeNull()
  expect(checkCoverage({ ...monitor, checks_24h: 288 }, '24h')).toBeNull()
})

test('counts both inclusive boundaries, excluding checks newer than the snapshot', () => {
  const recent = page([-1, 0, 24, 168, 169])
  recent.checks[3].ok = false
  expect(withCheckCounts({ ...monitor, uptime_7d: 66.7 }, recent, generated))
    .toMatchObject({ checks_24h: 2, checks_7d: 3 })
})

test('coverage does not contradict a known check count', () => {
  for (const [checks_24h, covered_slots_24h] of [[0, 288], [1, 2], [1, 0], [-1, 0], [NaN, 1]]) {
    expect(checkCoverage({ ...monitor, checks_24h, covered_slots_24h }, '24h')).toBeNull()
  }
  expect(checkCoverage({ ...monitor, checks_24h: 0, covered_slots_24h: 0 }, '24h')?.percent).toBe('0%')
  expect(checkCoverage({ ...monitor, checks_24h: 300, covered_slots_24h: 1 }, '24h')?.ratio).toBe('1/288')
})

test('a capped log must reach strictly beyond each window to prove its total', () => {
  const hours = Array.from({ length: 23 }, (_, i) => i)
  const read = (oldest: number) => withCheckCounts(monitor, page([...hours, oldest], 100), generated)
  expect(read(24).checks_24h).toBeUndefined()
  expect(read(25)).toMatchObject({ checks_24h: 23, checks_7d: undefined })
  expect(read(168).checks_7d).toBeUndefined()
  expect(read(169)).toMatchObject({ checks_24h: 23, checks_7d: 23 })
})

test('retains explicit API counts including zero and derives only missing counts', () => {
  const recent = page([0, 25])
  expect(withCheckCounts({ ...monitor, checks_7d: 52 }, recent, generated))
    .toMatchObject({ checks_24h: 1, checks_7d: 52 })
  const noData = { ...monitor, last_checked_at: null, uptime_24h: null, uptime_7d: null }
  expect(withCheckCounts(noData, page([]), generated)).toMatchObject({ checks_24h: 0, checks_7d: 0 })
  expect(withCheckCounts({ ...monitor, checks_24h: 0 }, recent, generated).checks_24h).toBe(0)
  expect(withCheckCounts({ ...monitor, last_checked_at: null }, page([]), generated).checks_24h)
    .toBeUndefined()
})

test('allows both one-decimal rounding ties and rejects incompatible percentages', () => {
  const recent = page(Array.from({ length: 16 }, (_, i) => i))
  for (const check of recent.checks.slice(1)) check.ok = false
  const read = (uptime: number | null) =>
    withCheckCounts({ ...monitor, uptime_24h: uptime }, recent, generated).checks_24h
  expect(read(6.2)).toBe(16)
  expect(read(6.3)).toBe(16)
  expect(read(6.4)).toBeUndefined()
  expect(read(null)).toBeUndefined()
})

test('does not infer totals from inconsistent metadata, rows or snapshot times', () => {
  const recent = page([0, 25, 169])
  const invalid = page([0, 25, 169])
  invalid.checks[1].checked_at = 'unknown'
  const duplicate = page([0, 25, 169])
  duplicate.checks[1].id = duplicate.checks[0].id
  for (const bad of [
    { ...recent, offset: 1 }, { ...recent, monitor_id: 2 }, { ...recent, total: 2 },
    { ...recent, total: 4 }, { ...recent, limit: 0 }, page([0, 169, 25]), page([2, 25, 169]),
    invalid, duplicate,
  ]) {
    const result = withCheckCounts(monitor, bad, generated)
    expect(result.checks_24h).toBeUndefined()
    expect(result.checks_7d).toBeUndefined()
  }
})
