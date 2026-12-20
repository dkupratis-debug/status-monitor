import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { useDashboard } from './useDashboard.ts'

const generated = '2026-12-11T16:00:00Z'
const checked = '2026-12-11T15:45:01Z'
const monitor = {
  id: 1, name: 'API', host: 'api.example.com', state: 'up', last_checked_at: checked,
  latency_ms: 42, uptime_24h: 100, uptime_7d: 100, open_incident: null,
}

async function mount(...statuses: Response[]) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2031-01-01T00:00:00Z'))
  const fetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) => {
    if (url.endsWith('/status')) return statuses.shift() ?? Response.error()
    if (url.includes('/incidents')) return Response.json({ incidents: [] })
    return Response.json({ monitor_id: 1, total: 2, offset: 0, limit: 24, checks: [
      { id: 2, ok: false, checked_at: '2026-12-11T16:00:01Z' },
      { id: 1, ok: true, checked_at: checked },
    ] })
  })
  vi.stubGlobal('fetch', fetch)
  const { result } = renderHook(useDashboard)
  await act(async () => vi.advanceTimersByTimeAsync(0))
  return { result, fetch }
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('re-reads an overdue first snapshot once to pick up startup checks', async () => {
  const stale = { ...monitor, last_checked_at: '2026-12-10T16:00:00Z' }
  const { result, fetch } = await mount(
    Response.json({ generated_at: generated, monitors: [stale] }),
    Response.json({ generated_at: generated, monitors: [{ ...monitor, last_checked_at: generated }] }),
  )
  expect(result.current.monitors[0].overdue).toBe(true)
  await act(async () => vi.advanceTimersByTimeAsync(15_000))
  expect(result.current.monitors[0].overdue).toBe(false)
  await act(async () => vi.advanceTimersByTimeAsync(60_000))
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/status'))).toHaveLength(2)
  expect(fetch.mock.calls.some(([url]) => url.includes('/internal/'))).toBe(false)
})

test('a manual refresh cancels the pending startup read even if data stays stale', async () => {
  const stale = { generated_at: generated, monitors: [{ ...monitor, last_checked_at: null }] }
  const { result, fetch } = await mount(Response.json(stale), Response.json(stale))
  await act(async () => result.current.refresh())
  await act(async () => vi.advanceTimersByTimeAsync(60_000))
  expect(fetch.mock.calls.filter(([url]) => url.endsWith('/status'))).toHaveLength(2)
})

test('expires on the exact server-based boundary without polling, even with a skewed clock', async () => {
  const { result, fetch } = await mount(Response.json({ generated_at: generated, monitors: [monitor] }))
  const requests = fetch.mock.calls.length
  await act(async () => vi.advanceTimersByTimeAsync(999))
  expect(result.current.monitors[0].overdue).toBe(false)
  await act(async () => vi.advanceTimersByTimeAsync(1))
  expect(result.current.monitors[0].overdue).toBe(true)
  await act(async () => vi.advanceTimersByTimeAsync(60_000))
  expect(result.current.now).toBe(Date.parse(generated) + 61_000)
  expect(fetch).toHaveBeenCalledTimes(requests)
})

test('catches up on tab visibility and ignores checks newer than a legacy snapshot', async () => {
  const legacy = { ...monitor, last_checked_at: undefined }
  const { result, fetch } = await mount(Response.json({ generated_at: generated, monitors: [legacy] }))
  const requests = fetch.mock.calls.length
  expect(result.current.page?.history[1]).toHaveLength(1)
  expect(result.current.monitors[0]).toMatchObject({
    lastCheckedAt: checked, overdue: false, checks_24h: 1, checks_7d: 1,
  })
  expect(fetch.mock.calls.filter(([url]) => url.includes('/checks'))).toHaveLength(1)
  vi.setSystemTime(Date.now() + 90_000)
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
  expect(result.current.monitors[0].overdue).toBe(true)
  expect(fetch).toHaveBeenCalledTimes(requests)
})

test('keeps saved readings on failed refresh and replaces them on a successful read-only retry', async () => {
  const recovered = { ...monitor, last_checked_at: generated }
  const { result, fetch } = await mount(
    Response.json({ generated_at: generated, monitors: [monitor] }),
    new Response(null, { status: 503 }),
    Response.json({ generated_at: generated, monitors: [recovered] }),
  )
  const saved = result.current.page
  expect(saved?.history[1]).toHaveLength(1)
  await act(async () => result.current.refresh())
  expect(result.current.error).toBeTruthy()
  expect(result.current.page).toBe(saved)
  expect(result.current.busy).toBe(false)
  await act(async () => result.current.refresh())
  expect(result.current.error).toBeNull()
  expect(result.current.monitors[0].lastCheckedAt).toBe(generated)
  for (const [url, init] of fetch.mock.calls) {
    expect(init?.method ?? 'GET').toBe('GET')
    expect(url).not.toContain('/internal/')
  }
})


test('a history response for another monitor cannot become this monitor log or legacy check time', async () => {
  vi.useFakeTimers()
  const legacy = { ...monitor, last_checked_at: undefined }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/status')) return Response.json({ generated_at: generated, monitors: [legacy] })
    if (url.includes('/incidents')) return Response.json({ incidents: [] })
    return Response.json({ monitor_id: 99, total: 1, offset: 0, limit: 24, checks: [
      { id: 1, ok: true, checked_at: checked, status_code: 200, latency_ms: 42 },
    ] })
  }))
  const { result } = renderHook(useDashboard)
  await act(async () => vi.advanceTimersByTimeAsync(0))
  expect(result.current.page?.history[1]).toBeNull()
  expect(result.current.monitors[0]).toMatchObject({ state: 'unknown', lastCheckedAt: null })
  expect(result.current.monitors[0].checks_24h).toBeUndefined()
})
