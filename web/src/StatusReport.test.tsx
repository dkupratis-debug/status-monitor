import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { StatusReport } from './StatusReport.tsx'
import type { TimedMonitor } from './useDashboard.ts'

const generatedAt = '2026-12-11T16:00:00Z'
const example: TimedMonitor = {
  id: 1, name: 'Depot', host: 'example.com', open_incident: null,
  state: 'up', lastCheckedAt: '2026-12-11T15:55:00Z', overdue: false, latency_ms: 80,
  checks_24h: 1, checks_7d: 16, uptime_24h: 100, uptime_7d: 93.8,
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('copies and downloads the same snapshot and flags stale observations', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const props = { generatedAt, monitors: [{
    ...example, overdue: true, lastCheckedAt: '2026-12-11T15:00:00Z',
    covered_slots_24h: 1, covered_slots_7d: 15,
  }] }
  const view = render(<StatusReport {...props} outdated={false} />)
  expect(screen.getByLabelText('Status report text')).not.toBeVisible()
  fireEvent.click(screen.getByText('Status report'))
  const link = screen.getByRole('link', { name: 'Download .txt' })
  expect(link).toHaveAttribute('download', 'status-report.txt')
  const text = decodeURIComponent(link.getAttribute('href')!.split(',')[1])
  expect(text).toContain('Depot — Unknown (check overdue)')
  expect(text).toContain('Last check 2026-12-11 15:00:00 UTC · passed')
  expect(text).toContain('100.0% (1/1 passed) · 7d 93.8% (15/16 passed)')
  expect(text).toContain('Coverage of five-minute periods · 24h 0.35% (1/288) · 7d 0.74% (15/')
  expect(text).not.toContain(example.host)
  fireEvent.click(screen.getByRole('button', { name: 'Copy report' }))
  expect(await screen.findByText('Report copied.')).toBeVisible()
  expect(writeText).toHaveBeenCalledWith(text)
  expect(fetch).not.toHaveBeenCalled()
  view.rerender(<StatusReport generatedAt={generatedAt} monitors={[example]} outdated />)
  expect(screen.queryByText('Report copied.')).toBeNull()
  expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toContain('Unknown (refresh failed)')
})

test('selects plain text if copying fails, without inferring ambiguous counts or exposing URLs', async () => {
  const monitor = {
    ...example, name: 'https://example.com/path', lastCheckedAt: null,
    checks_24h: undefined, checks_7d: 2000, uptime_7d: 98,
  }
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) } })
  render(<StatusReport generatedAt={generatedAt} monitors={[monitor]} outdated={false} />)
  fireEvent.click(screen.getByText('Status report'))
  fireEvent.click(screen.getByRole('button', { name: 'Copy report' }))
  expect(await screen.findByText(/Copy was blocked/)).toBeVisible()
  const field = screen.getByRole<HTMLTextAreaElement>('textbox')
  expect(field).toHaveFocus()
  expect(field.selectionEnd - field.selectionStart).toBe(field.value.length)
  expect(field.value).toContain('Monitor #1 — Unknown')
  expect(field.value).not.toContain('example.com')
  expect(field.value).toContain('100.0% (count unknown) · 7d 98.0% (2000 checks)')
  expect(field.value).toContain('Coverage of five-minute periods · 24h unavailable · 7d unavailable')
})

test.each([undefined, '100', Number.NaN, Infinity, -1, 101])('renders an unavailable rate for malformed uptime %s', (value) => {
  render(<StatusReport generatedAt={generatedAt} monitors={[{
    ...example, uptime_24h: value as unknown as number,
  }]} outdated={false} />)
  expect(screen.getByLabelText<HTMLTextAreaElement>('Status report text').value)
    .toContain('Observed uptime · 24h unavailable')
})

test('does not call a non-null percentage a zero-check result', () => {
  render(<StatusReport generatedAt={generatedAt} monitors={[{
    ...example, checks_24h: 0, uptime_24h: 100,
  }]} outdated={false} />)
  expect(screen.getByLabelText<HTMLTextAreaElement>('Status report text').value)
    .toContain('Observed uptime · 24h unavailable')
})
