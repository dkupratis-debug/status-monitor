import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import { fullTimeline, historyCsv, makeRow } from './historyModel.ts'
import { Timeline } from './Timeline.tsx'
import type { TimedMonitor } from './useDashboard.ts'
import type { TimelineBucket } from './types.ts'

const generatedAt = '2026-12-07T12:00:00Z'
const end = Date.parse(generatedAt)
const good = { checked_at: generatedAt, ok: true, status_code: 200, latency_ms: 29 }
const failure = { checked_at: '2026-12-01T11:00:00Z', ok: false, status_code: 503, latency_ms: null }
const empty: TimelineBucket = {
  checks: 0, passed: 0, covered_slots: 0, p95_ms: null, latest: null, latest_failure: null,
}
const week = [
  { ...empty, checks: 1, covered_slots: 1, latest: failure, latest_failure: failure },
  ...Array(5).fill(empty) as TimelineBucket[],
  { ...empty, checks: 25, passed: 25, covered_slots: 24, latest: good, p95_ms: 82 },
]
const depot: TimedMonitor = {
  id: 8, host: null, name: 'Depot', state: 'up', lastCheckedAt: generatedAt, overdue: false,
  latency_ms: 29, checks_7d: 26, covered_slots_7d: 25, uptime_7d: 96.2,
  uptime_24h: 100, timeline_7d: week, open_incident: null,
}

afterEach(() => {
  cleanup()
  history.replaceState(null, '', location.pathname)
  vi.unstubAllGlobals()
})

test('shows failures outside the log and compares p95 and coverage even when the log fails', () => {
  render(<Timeline monitors={[depot]} history={{ 8: null }} generatedAt={generatedAt} />)
  expect(screen.queryByText(/Partial history/)).toBeNull()
  expect(screen.getByText(/Latest failure ·/)).toHaveTextContent('HTTP 503')
  expect(screen.getByText('P95 latency · Unavailable')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Coverage' }))
  expect(screen.getByText('0/288 periods covered')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: /24 of 288 periods covered/ }))
  expect(screen.getByText('25 of 25 passed')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'P95 latency' }))
  expect(screen.getByText('P95 latency · 82 ms')).toBeVisible()
  expect(screen.getByRole('button', { name: /95th percentile 82 ms/ })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
  expect(screen.getByText('History unavailable.')).toBeVisible()
  expect(screen.queryByRole('link', { name: /CSV/ })).toBeNull()
})

test('rejects inconsistent rollups and falls back to a clearly marked partial log', () => {
  for (const first of [{ checks: -1 }, { p95_ms: -1 }, { covered_slots: 2 },
    { latest_failure: null }, { latest: { ...failure, checked_at: 'bad' } }]) {
    expect(fullTimeline({ ...depot, timeline_7d: [{ ...week[0], ...first }, ...week.slice(1)] }, '7d', end)).toBeNull()
  }
  expect(fullTimeline({ ...depot, uptime_7d: 100 }, '7d', end)).toBeNull()
  render(<Timeline monitors={[{ ...depot, checks_7d: 27 }]} history={{ 8: [{ ...good, id: 99 }] }} generatedAt={generatedAt} />)
  expect(screen.getByText(/Partial history/)).toBeVisible()
  expect(screen.getByText('1 of 1 passed')).toBeVisible()
  expect(screen.queryByRole('link', { name: /CSV/ })).toBeNull()
})

test('CSV retains UTC boundaries, real zeros and missing values without notes, addresses or formulas', () => {
  const row = makeRow({ ...depot, name: '=bad(),\nother', host: 'example.com' }, null, end, '7d')
  const csv = historyCsv([row], false)!
  expect(csv.trim().split('\r\n')).toHaveLength(8)
  expect(csv).not.toMatch(/bad|other|example\.com/)
  expect(csv).toContain('snapshot,8,Monitor #8,2026-11-30T12:00:00.000Z,2026-12-01T12:00:00.000Z,1,0,1,1,288,,2026-12-01T11:00:00.000Z,503')
  expect(csv).toContain(',25,25,0,24,288,82,,')
  expect(historyCsv([row, { ...row, aggregated: false }], false)).toBeNull()
})

test('does not export rollups whose observations contradict the counts or snapshot window', () => {
  const inconsistent = [
    { ...week[0], latest: { ...failure, ok: true } },
    { ...week[0], latest: { ...failure, checked_at: '2027-01-01T00:00:00Z' }, latest_failure: { ...failure, checked_at: '2027-01-01T00:00:00Z' } },
    { ...week[0], latest: { ...failure, checked_at: '2026-11-01T00:00:00Z' } },
    { ...week[0], latest_failure: { ...failure, checked_at: '2026-12-01T11:30:00Z' } },
  ]
  for (const first of inconsistent) {
    const row = makeRow({ ...depot, timeline_7d: [first, ...week.slice(1)] }, null, end, '7d')
    expect(row.aggregated).toBe(false)
    expect(historyCsv([row], false)).toBeNull()
  }
  for (const uptime_7d of [Number.NaN, Infinity, '96.2' as unknown as number]) {
    expect(makeRow({ ...depot, uptime_7d }, null, end, '7d').aggregated).toBe(false)
  }
})

test('accepts the oldest inclusive boundary and backward-looking block boundary', () => {
  for (const days of [7, 6]) {
    const observation = { ...failure, checked_at: new Date(end - days * 86_400_000).toISOString() }
    const timeline_7d = [{ ...week[0], latest: observation, latest_failure: observation }, ...week.slice(1)]
    expect(makeRow({ ...depot, timeline_7d }, null, end, '7d').aggregated).toBe(true)
  }
})

test('retains a valid server bucket when sub-millisecond precision is lost at its boundary', () => {
  const snapshot = Date.parse('2026-12-20T18:00:00.000500Z')
  const observation = { ...good, checked_at: '2026-12-20T15:00:00.000600Z' }
  const timeline_24h = [...Array(7).fill(empty) as TimelineBucket[], {
    ...empty, checks: 1, passed: 1, covered_slots: 1, latest: observation, p95_ms: 29,
  }]
  const value = { ...depot, checks_24h: 1, covered_slots_24h: 1, uptime_24h: 100, timeline_24h }
  expect(makeRow(value, null, snapshot, '24h').aggregated).toBe(true)
})

test('the case study and its exports are marked fictional, with consistent exact totals and no API calls', () => {
  history.replaceState(null, '', '#example')
  vi.stubGlobal('fetch', vi.fn())
  render(<App />)
  expect(screen.getByRole('heading', { name: /What can 100% uptime hide/ })).toBeVisible()
  const csv = () => decodeURIComponent(screen.getByRole('link', { name: /Download CSV/ })
    .getAttribute('href')!.split(',')[1]).trim().split('\r\n')
  expect(csv()).toHaveLength(22)
  expect(csv().slice(1).every(line => line.startsWith('fictional,'))).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Coverage' }))
  expect(screen.getByRole('button', { name: /Arrivals, .*1 of 288 periods covered/ })).toHaveTextContent('<1%')
  fireEvent.click(screen.getByText('Status report'))
  const report = screen.getByRole<HTMLTextAreaElement>('textbox').value
  expect(report).toMatch(/^Fictional example/)
  expect(report).toContain('99.9% (2014/2016 passed)')
  expect(report).toContain('Last failure in 7d · 2026-12-03 11:53:00 UTC · HTTP 503')
  expect(report).toContain('0.35% (1/288)')
  fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
  expect(csv()).toHaveLength(25)
  fireEvent.click(screen.getByRole('button', { name: 'P95 latency' }))
  expect(screen.getByText('P95 latency · 1640 ms')).toBeVisible()
  expect(fetch).not.toHaveBeenCalled()
})

test('a shared scenario restores the rule and step, including a second link opened on the same page', () => {
  history.replaceState(null, '', '#simulate?scenario=sustained&step=3&threshold=3')
  vi.stubGlobal('fetch', vi.fn())
  vi.stubGlobal('scrollTo', vi.fn())
  render(<App />)
  expect(screen.getByLabelText('Scenario')).toHaveValue('sustained')
  expect(screen.getByLabelText('Open after')).toHaveValue('3')
  expect(screen.getByRole('heading', { name: 'Incident opened' })).toBeVisible()
  history.replaceState(null, '', '#simulate?scenario=gap&step=3&threshold=1')
  fireEvent(window, new HashChangeEvent('hashchange'))
  expect(screen.getByRole('heading', { name: 'Status unknown' })).toBeVisible()
  expect(screen.getByLabelText('Open after')).toHaveValue('1')
  fireEvent.click(screen.getByRole('button', { name: 'Case study' }))
  expect(location.hash).toBe('#example')
  expect(fetch).not.toHaveBeenCalled()
})

test('the real timeline is usable before optional log and incident requests finish', async () => {
  const monitor = { ...depot, last_checked_at: generatedAt, timeline_24h: Array(8).fill(empty),
    uptime_24h: null, checks_24h: 0, covered_slots_24h: 0 }
  const fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith('/status')) return Response.json({ generated_at: generatedAt, monitors: [monitor] })
    return new Promise<Response>(() => {})
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<App />)
  fireEvent.click(await screen.findByRole('button', { name: 'Timeline' }))
  expect(screen.getByText('Loading incident history.')).toBeVisible()
  const timeline = within(screen.getByRole('region', { name: 'Check timeline' }))
  expect(timeline.getByText(/HTTP 503/)).toBeVisible()
  const requests = fetchMock.mock.calls.length
  fireEvent.click(timeline.getByRole('button', { name: 'Coverage' }))
  expect(fetchMock).toHaveBeenCalledTimes(requests)
})
