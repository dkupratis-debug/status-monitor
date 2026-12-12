import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { Timeline } from './Timeline.tsx'
import type { TimedMonitor } from './useDashboard.ts'

afterEach(cleanup)

const generatedAt = '2026-12-11T16:00:00Z'
const monitor: TimedMonitor = {
  id: 1, name: 'Depot', host: 'example.com', open_incident: null,
  state: 'up', lastCheckedAt: generatedAt, overdue: false, latency_ms: 80,
  checks_24h: 3, checks_7d: 4, uptime_24h: 100, uptime_7d: 75,
}

function reading(id: number, hoursAgo: number, ok = true) {
  return {
    id, ok, checked_at: new Date(Date.parse(generatedAt) - hoursAgo * 3600000).toISOString(),
    latency_ms: 80, status_code: ok ? 200 : 503,
  }
}

test('shows a recorded failure, inspects a gap and jumps back to the failure', () => {
  const history = { 1: [reading(4, 0), reading(3, 3), reading(2, 24), reading(1, 168, false)] }
  render(<Timeline monitors={[monitor]} history={history} generatedAt={generatedAt} />)
  expect(screen.getByText(/Latest failure ·/)).toHaveTextContent('HTTP 503')
  const gap = screen.getAllByRole('button', { name: /No checks recorded/ })[0]
  fireEvent.click(gap)
  expect(gap).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('No checks recorded')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Latest failure' }))
  expect(screen.getByText(/HTTP 503/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
  expect(screen.queryByText(/HTTP 503/)).not.toBeInTheDocument()
  expect(screen.getAllByRole('button', { name: /Depot,/ })).toHaveLength(8)
  // At the inclusive 24-hour boundary there's one check. The final block
  // contains the check exactly three hours earlier and the snapshot itself.
  expect(screen.getAllByRole('button', { name: /1 of 1 passed/ })).toHaveLength(1)
  expect(screen.getAllByRole('button', { name: /No checks recorded/ })).toHaveLength(6)
  expect(screen.getByRole('button', { name: /2 of 2 passed/ })).toHaveAttribute('aria-pressed', 'true')
})

test('distinguishes a capped log, an older API, and a missing history from empty periods', () => {
  const history = { 1: [reading(3, 1)], 2: [], 3: null }
  const monitors = [monitor, { ...monitor, id: 2, name: 'Old', checks_7d: undefined },
    { ...monitor, id: 3, name: 'Offline' }]
  render(<Timeline monitors={monitors} history={history} generatedAt={generatedAt} />)
  const timeline = within(screen.getByRole('region', { name: 'Check timeline' }))
  expect(timeline.getByText(/Partial history/)).toBeVisible()
  expect(timeline.getAllByRole('button', { name: /No data in this log/ })).toHaveLength(13)
  expect(timeline.queryByRole('button', { name: /No checks recorded/ })).not.toBeInTheDocument()
  expect(timeline.getByText('History unavailable.')).toBeVisible()
})

test('groups multiple services while keeping the most recent failure in focus', () => {
  const history = { 1: [reading(1, 45, false)], 2: [reading(2, 2, false)] }
  const monitors = [monitor, { ...monitor, id: 2, name: 'Checkout' }]
  render(<Timeline monitors={monitors} history={history} generatedAt={generatedAt} />)
  const latest = screen.getByRole('button', { name: /Checkout, .*0 of 1 passed/ })
  expect(latest).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: /Depot, .*0 of 1 passed/ }))
  expect(latest).toHaveAttribute('aria-pressed', 'false')
})

test('keeps the failure visible alongside a later successful check in the same block', () => {
  const success = { ...reading(3, 0), checked_at: '2026-12-11T15:59:45Z' }
  const failure = { ...reading(2, 0, false), checked_at: '2026-12-11T15:59:15Z' }
  const history = { 1: [success, failure, reading(1, 2, false)] }
  render(<Timeline monitors={[monitor]} history={history} generatedAt={generatedAt} />)
  fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
  expect(screen.getByText('1 of 3 passed')).toBeVisible()
  const failed = screen.getByText(/Latest failure ·/)
  const passed = screen.getByText(/Latest success ·/)
  expect(failed).toHaveTextContent('HTTP 503')
  expect(passed).toHaveTextContent('HTTP 200')
  expect(failed.querySelector('time')).toHaveAttribute('datetime', failure.checked_at)
  expect(passed.querySelector('time')).toHaveAttribute('datetime', success.checked_at)
  expect(passed.querySelector('time')?.textContent).not.toEqual(failed.querySelector('time')?.textContent)
  fireEvent.click(screen.getAllByRole('button', { name: /No checks recorded/ })[0])
  expect(screen.queryByText(/Latest (failure|success) ·/)).not.toBeInTheDocument()
})

test('does not present an older success as a recovery after a failed request', () => {
  const failure = { ...reading(2, 1, false), status_code: null, latency_ms: null }
  const history = { 1: [failure, reading(1, 2)] }
  render(<Timeline monitors={[monitor]} history={history} generatedAt={generatedAt} />)
  expect(screen.getByText(/Latest failure ·/)).toHaveTextContent('No HTTP response')
  expect(screen.queryByText(/Latest success ·/)).not.toBeInTheDocument()
})

test('drops a selected gap if the service history becomes unavailable', () => {
  const history = { 1: [reading(1, 1)] }
  const { rerender } = render(<Timeline monitors={[monitor]} history={history} generatedAt={generatedAt} />)
  fireEvent.click(screen.getAllByRole('button', { name: /No data in this log/ })[0])
  expect(screen.getByText('No data in this log')).toBeVisible()
  rerender(<Timeline monitors={[monitor]} history={{ 1: null }} generatedAt={generatedAt} />)
  expect(screen.getByText('History unavailable.')).toBeVisible()
  expect(screen.queryByText('No data in this log')).not.toBeInTheDocument()
})
