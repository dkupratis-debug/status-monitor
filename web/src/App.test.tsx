import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import type { CheckPage, IncidentPage, StatusResponse } from './types.ts'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const operational: StatusResponse = {
  generated_at: '2026-12-04T16:00:00Z',
  monitors: [
    {
      id: 1,
      name: 'API',
      host: 'api.example.com',
      state: 'up',
      latency_ms: 42,
      uptime_24h: 99.5,
      uptime_7d: 98.0,
      open_incident: null,
    },
  ],
}

const noIncidents: IncidentPage = {
  limit: 20,
  offset: 0,
  total: 0,
  incidents: [],
}

const checks: CheckPage = {
  monitor_id: 1,
  limit: 24,
  offset: 0,
  total: 2,
  checks: [
    {
      id: 2,
      checked_at: '2026-12-04T16:00:00Z',
      ok: true,
      status_code: 200,
      latency_ms: 42,
      error: null,
    },
    {
      id: 1,
      checked_at: '2026-12-04T15:55:00Z',
      ok: false,
      status_code: 503,
      latency_ms: 10,
      error: 'HTTP 503',
    },
  ],
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

test('shows a loading message before the status arrives', async () => {
  let resolveStatus: (response: Response) => void = () => {}
  const pending = new Promise<Response>((resolve) => {
    resolveStatus = resolve
  })
  vi.stubGlobal('fetch', vi.fn(() => pending))

  render(<App />)
  expect(screen.getByRole('status')).toHaveTextContent('Loading status')

  resolveStatus(json({ generated_at: '2026-12-04T16:00:00Z', monitors: [] }))
  expect(await screen.findByText('No monitors are enabled.')).toBeInTheDocument()
})

test('shows an empty state when no monitors are enabled', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => json({ generated_at: '2026-12-04T16:00:00Z', monitors: [] })),
  )

  render(<App />)
  expect(await screen.findByText('No monitors are enabled.')).toBeInTheDocument()
  expect(screen.queryByText('All systems operational')).not.toBeInTheDocument()
})

test('shows an error when the status request fails', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => json({ detail: 'nope' }, 500)))

  render(<App />)
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The status page could not load.',
  )
})

test('shows operational status, host, uptime, and recent checks', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url)
      if (path.endsWith('/status')) {
        return json(operational)
      }
      if (path.includes('/incidents')) {
        return json(noIncidents)
      }
      return json(checks)
    }),
  )

  render(<App />)
  expect(await screen.findByText('All systems operational')).toBeInTheDocument()
  expect(screen.getByRole('heading', { name: 'API' })).toBeInTheDocument()
  expect(screen.getByText('api.example.com')).toBeInTheDocument()
  expect(screen.getByText('Up')).toBeInTheDocument()
  expect(screen.getByText('42 ms')).toBeInTheDocument()
  expect(screen.getByText('99.5%')).toBeInTheDocument()
  expect(screen.getByText('98.0%')).toBeInTheDocument()
  expect(screen.getByText('1 of 2 recent checks succeeded.')).toBeInTheDocument()
  expect(screen.getByText(/Up, /)).toBeInTheDocument()
  expect(screen.getByText(/Down, /)).toBeInTheDocument()
})

test('shows a partial outage and missing uptime as no data', async () => {
  const body: StatusResponse = {
    generated_at: '2026-12-04T16:00:00Z',
    monitors: [
      operational.monitors[0],
      {
        id: 2,
        name: 'Quiet',
        host: 'quiet.example.com',
        state: 'down',
        latency_ms: null,
        uptime_24h: null,
        uptime_7d: null,
        open_incident: null,
      },
    ],
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url)
      if (path.endsWith('/status')) {
        return json(body)
      }
      if (path.includes('/incidents')) {
        return json(noIncidents)
      }
      return json({ ...checks, monitor_id: 2, total: 0, checks: [] })
    }),
  )

  render(<App />)
  expect(await screen.findByText('Partial outage')).toBeInTheDocument()
  expect(screen.getByText('Down')).toBeInTheDocument()
  expect(screen.getAllByText('No data').length).toBeGreaterThan(0)
  expect(screen.getAllByText('No recent checks.').length).toBeGreaterThan(0)
})

test('shows active and recent incidents', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url)
      if (path.endsWith('/status')) {
        return json({
          ...operational,
          monitors: [
            {
              ...operational.monitors[0],
              state: 'down',
              open_incident: { id: 7, started_at: '2026-12-04T14:00:00Z' },
            },
          ],
        })
      }
      if (path.includes('state=open')) {
        return json({
          ...noIncidents,
          total: 1,
          incidents: [
            {
              id: 7,
              monitor_id: 1,
              monitor_name: 'API',
              host: 'api.example.com',
              started_at: '2026-12-04T14:00:00Z',
              resolved_at: null,
              state: 'open',
            },
          ],
        })
      }
      if (path.includes('/incidents')) {
        return json({
          ...noIncidents,
          total: 2,
          incidents: [
            {
              id: 7,
              monitor_id: 1,
              monitor_name: 'API',
              host: 'api.example.com',
              started_at: '2026-12-04T14:00:00Z',
              resolved_at: null,
              state: 'open',
            },
            {
              id: 3,
              monitor_id: 1,
              monitor_name: 'API',
              host: 'api.example.com',
              started_at: '2026-12-04T10:00:00Z',
              resolved_at: '2026-12-04T12:00:00Z',
              state: 'resolved',
            },
          ],
        })
      }
      return json(checks)
    }),
  )

  render(<App />)
  expect(await screen.findByRole('heading', { name: 'Active incidents' })).toBeInTheDocument()
  expect(screen.getAllByText(/Ongoing/).length).toBeGreaterThan(0)
  expect(screen.getByText(/Duration 2 hours/)).toBeInTheDocument()
  expect(screen.getByText(/Incident open since/)).toBeInTheDocument()
})

test('shows an empty incident history', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url)
      if (path.endsWith('/status')) {
        return json(operational)
      }
      if (path.includes('/incidents')) {
        return json(noIncidents)
      }
      return json({ ...checks, total: 0, checks: [] })
    }),
  )

  render(<App />)
  expect(await screen.findByText('No active incidents.')).toBeInTheDocument()
  expect(screen.getByText('No incidents yet.')).toBeInTheDocument()
})

test('keeps monitor status when incident history fails', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url)
      if (path.endsWith('/status')) {
        return json(operational)
      }
      if (path.includes('/incidents')) {
        return json({ detail: 'nope' }, 500)
      }
      return json(checks)
    }),
  )

  render(<App />)
  expect(await screen.findByText('All systems operational')).toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('Incident history could not load.')
})
