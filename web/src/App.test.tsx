import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
    },
    {
      id: 1,
      checked_at: '2026-12-04T15:55:00Z',
      ok: false,
      status_code: 503,
      latency_ms: 10,
    },
  ],
}

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  localStorage.clear()
  history.replaceState(null, '', location.pathname)
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

test('shows a loading message before the status arrives', async () => {
  let release: () => void = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      await gate
      return json({ generated_at: '2026-12-04T16:00:00Z', monitors: [] })
    }),
  )

  render(<App />)
  expect(screen.getByRole('status')).toHaveTextContent('Loading status')
  expect(screen.getByText(/first load can take a minute/)).toBeInTheDocument()
  fireEvent.click(screen.getByText('Replay an incident'))
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  expect(screen.getByText(/First failure/)).toBeVisible()
  expect(screen.queryByRole('article')).not.toBeInTheDocument()

  release()
  expect(await screen.findByText('No monitors are enabled.')).toBeInTheDocument()
  expect(screen.getByText(/First failure/)).toBeVisible()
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
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled()
})

test('times out, retries successfully, and ignores a late response', async () => {
  vi.useFakeTimers()
  const statusSignals: AbortSignal[] = []
  let finishFirstStatus: (response: Response) => void = () => {}
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/status') && init?.signal) {
      statusSignals.push(init.signal)
      if (statusSignals.length === 1) {
        return new Promise<Response>((resolve) => {
          finishFirstStatus = resolve
        })
      }
      return json(operational)
    }
    if (url.includes('/incidents')) {
      return json(noIncidents)
    }
    return json(checks)
  }))

  render(<App />)
  await act(async () => vi.advanceTimersByTimeAsync(59_999))
  expect(screen.getByRole('status')).toHaveTextContent('Loading status')

  await act(async () => vi.advanceTimersByTimeAsync(1))
  expect(screen.getByRole('alert')).toHaveTextContent('Loading status took too long')
  expect(statusSignals[0].aborted).toBe(true)

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  })
  expect(screen.getByText('All systems operational')).toBeInTheDocument()
  expect(statusSignals).toHaveLength(2)
  expect(statusSignals[1].aborted).toBe(false)

  await act(async () => {
    finishFirstStatus(json({ ...operational, monitors: [] }))
  })
  expect(screen.getByText('All systems operational')).toBeInTheDocument()
  expect(screen.queryByText('No monitors are enabled.')).not.toBeInTheDocument()
})

test('shows the snapshot while optional history hangs and bounds that wait', async () => {
  vi.useFakeTimers()
  const detailSignals: AbortSignal[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith('/config')) {
      return json({ demo_mode: false })
    }
    if (url.endsWith('/status')) {
      return json({
        ...operational,
        monitors: [{ ...operational.monitors[0], last_checked_at: operational.generated_at }],
      })
    }
    if (init?.signal) {
      detailSignals.push(init.signal)
    }
    return new Promise<Response>(() => {})
  }))

  render(<App />)
  await act(async () => vi.advanceTimersByTimeAsync(0))
  expect(screen.getByText('All systems operational')).toBeInTheDocument()
  expect(screen.getByText('Loading check history.')).toBeInTheDocument()
  expect(screen.getByText('Loading incident history.')).toBeInTheDocument()

  await act(async () => vi.advanceTimersByTimeAsync(10_000))
  expect(screen.getByText('All systems operational')).toBeInTheDocument()
  expect(screen.getByText('History unavailable.')).toBeInTheDocument()
  expect(screen.getByRole('alert')).toHaveTextContent('Incident history could not load.')
  expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  expect(detailSignals).toHaveLength(3)
  expect(detailSignals.every((signal) => signal.aborted)).toBe(true)
})

test('cancels pending public requests when the page unmounts', () => {
  const signals: AbortSignal[] = []
  vi.stubGlobal('fetch', vi.fn((_url: string, init?: RequestInit) => {
    if (init?.signal) {
      signals.push(init.signal)
    }
    return new Promise<Response>(() => {})
  }))

  const { unmount } = render(<App />)
  expect(signals).toHaveLength(2)
  unmount()
  expect(signals.every((signal) => signal.aborted)).toBe(true)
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
  expect(screen.getByText('Last latency').nextElementSibling).toHaveTextContent('42 ms')
  fireEvent.click(screen.getByText('Check log'))
  const log = within(screen.getByRole('table'))
  expect(log.getAllByRole('row')).toHaveLength(3)
  expect(log.getByText(/503/)).toHaveTextContent('Failed')
  expect(screen.getByText('99.5%')).toBeInTheDocument()
  expect(screen.getByText('98.0%')).toBeInTheDocument()
  expect(screen.getByRole('article')).toHaveTextContent('24h coverage Unavailable')
  expect(screen.getByRole('article')).toHaveTextContent('7d coverage Unavailable')
  expect(screen.getByText('Last checked')).toBeInTheDocument()
  const latestCheck = checks.checks[0].checked_at
  expect(
    within(screen.getByRole('article')).getByText(new Date(latestCheck).toLocaleString()),
  ).toHaveAttribute('datetime', latestCheck)
  expect(screen.getByText('1 of 2 recent checks succeeded.')).toBeInTheDocument()
  const trace = screen.getByRole('slider', { name: /Inspect API checks/ })
  expect(trace).toHaveAttribute('aria-valuetext', expect.stringContaining('Passed, HTTP 200 · 42 ms'))
  fireEvent.change(trace, { target: { value: '0' } })
  expect(trace).toHaveAttribute('aria-valuetext', expect.stringContaining('Failed, HTTP 503 · 10 ms'))
  expect(screen.getByText('Last latency').nextElementSibling).toHaveTextContent('42 ms')
})

const uptimePeriods = [
  { field: 'uptime_24h', label: '24h uptime', otherLabel: '7d uptime', otherValue: '98.0%' },
  { field: 'uptime_7d', label: '7d uptime', otherLabel: '24h uptime', otherValue: '99.5%' },
] as const

async function verifyUptimeCard(
  period: typeof uptimePeriods[number], value: unknown, expected: string, overflow = false,
) {
  const snapshot = {
    ...operational,
    monitors: [
      { ...operational.monitors[0], last_checked_at: operational.generated_at, [period.field]: value },
      { ...operational.monitors[0], id: 2, name: 'Unaffected', last_checked_at: operational.generated_at },
    ],
  }
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/config')) return json({ demo_mode: false })
    if (url.endsWith('/status')) {
      // JSON.stringify would turn Infinity into null. An overflowing JSON number
      // exercises the real Response.json parser instead of replacing that parser.
      if (overflow) return new Response(JSON.stringify(snapshot).replace('"overflow"', '1e309'), {
        headers: { 'Content-Type': 'application/json' },
      })
      return json(snapshot)
    }
    if (url.includes('/incidents')) return json(noIncidents)
    const monitorId = Number(url.match(/\/monitors\/(\d+)\/checks/)?.[1])
    if (monitorId === 1 || monitorId === 2) {
      return json({ ...checks, monitor_id: monitorId, total: 0, checks: [] })
    }
    throw new Error('Unexpected test request')
  }))

  render(<App />)
  const card = within(await screen.findByRole('article', { name: 'API' }))
  const metric = (label: string) => card.getByText(label).nextElementSibling?.querySelector('span')?.textContent
  expect(metric(period.label)).toBe(expected)
  expect(metric(period.otherLabel)).toBe(period.otherValue)
  const unaffected = screen.getByRole('article', { name: 'Unaffected' })
  expect(unaffected).toBeVisible()
  expect(within(unaffected).getByText('99.5%')).toBeVisible()
  expect(within(unaffected).getByText('98.0%')).toBeVisible()
  await screen.findByText('No active incidents.')
  expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled()
}

const invalidUptime = [
  { name: 'missing value', value: undefined },
  { name: 'numeric string', value: '99.5' },
  { name: 'object', value: {} },
  { name: 'boolean', value: true },
  { name: 'negative rate', value: -1 },
  { name: 'rate above 100', value: 101 },
]

test.each(uptimePeriods.flatMap(period => invalidUptime.map(input => ({ ...input, period }))))(
  'uptime cards retain the dashboard for $name in $period.field', async ({ period, value }) => {
    await verifyUptimeCard(period, value, 'Unavailable')
  },
)

test.each(uptimePeriods)('uptime cards reject an overflowing JSON number in $field', async period => {
  await verifyUptimeCard(period, 'overflow', 'Unavailable', true)
})

test.each(uptimePeriods.flatMap(period => [
  { value: 0, expected: '0.0%' },
  { value: 100, expected: '100.0%' },
  { value: null, expected: 'No data' },
].map(input => ({ ...input, period }))))(
  'uptime cards preserve $expected in $period.field', async ({ period, value, expected }) => {
    await verifyUptimeCard(period, value, expected)
  },
)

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
        last_checked_at: operational.generated_at,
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
      const monitorId = Number(path.match(/\/monitors\/(\d+)\/checks/)?.[1])
      return json({ ...checks, monitor_id: monitorId, total: 0, checks: [] })
    }),
  )

  render(<App />)
  expect(await screen.findByText('Partial outage')).toBeInTheDocument()
  expect(screen.getByText('Down')).toBeInTheDocument()
  expect(screen.getAllByText('No data').length).toBeGreaterThan(0)
  expect(screen.getByText('No checks yet')).toBeInTheDocument()
  expect(screen.getByText('Unknown')).toBeInTheDocument()
  expect(screen.getAllByText('No recent checks.').length).toBeGreaterThan(0)
})

test('shows when the last check cannot be retrieved', async () => {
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
      return json({ detail: 'History unavailable' }, 500)
    }),
  )

  render(<App />)
  expect(await screen.findByText('Check time unavailable')).toBeInTheDocument()
  expect(screen.getByText('Status unknown')).toBeInTheDocument()
  expect(screen.queryByText('All systems operational')).not.toBeInTheDocument()
  expect(screen.queryByText('No checks yet')).not.toBeInTheDocument()
})

test.each([
  ['2026-12-04T15:45:01Z', 'All systems operational', false],
  ['2026-12-04T15:45:00Z', 'Checks overdue', true],
])('uses the status timestamp to assess a check at %s', async (checkedAt, label, overdue) => {
  const body: StatusResponse = {
    ...operational,
    monitors: [
      { ...operational.monitors[0], last_checked_at: checkedAt },
      { ...operational.monitors[0], id: 2, name: 'Web', last_checked_at: operational.generated_at },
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
      return json({ detail: 'History unavailable' }, 500)
    }),
  )

  render(<App />)
  expect(await screen.findByText(label)).toBeInTheDocument()
  const status = screen.getByText(label).closest('.banner')
  expect(status?.querySelector('time')).toHaveAttribute('datetime', operational.generated_at)
  if (overdue) {
    expect(screen.getByText('Check overdue')).toBeInTheDocument()
    expect(screen.getByText('Check overdue').closest('article')).toHaveTextContent('Passed')
    expect(screen.queryByText('All systems operational')).not.toBeInTheDocument()
  } else {
    expect(screen.queryByText('Check overdue')).not.toBeInTheDocument()
  }
})

test('uses legacy history that belongs to the requested snapshot', async () => {
  const earlier = '2026-12-04T15:40:00Z'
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
      return json({
        ...checks,
        checks: [
          { ...checks.checks[0], checked_at: '2026-12-04T16:01:00Z' },
          { ...checks.checks[1], checked_at: earlier },
        ],
      })
    }),
  )

  render(<App />)
  expect(await screen.findByText('Checks overdue')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('The last check ran 20 min ago.')
  expect(
    within(screen.getByRole('article')).getByText(new Date(earlier).toLocaleString()),
  ).toHaveAttribute('datetime', earlier)
})

test('keeps active incidents out of the resolved list', async () => {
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
  const resolved = within(screen.getByRole('region', { name: 'Resolved incidents' }))
  expect(resolved.getAllByText(/Duration 2 hours/)).toHaveLength(1)
  expect(resolved.queryByText(/Ongoing/)).not.toBeInTheDocument()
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
  expect(screen.getByText('No resolved incidents.')).toBeInTheDocument()
})

test('shows demo sign-in details in Admin and logs in and out', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = String(url)
      if (path.endsWith('/config')) {
        return json({
          demo_mode: true,
          demo_email: 'demo@example.com',
          demo_password: 'demo-password',
          monitor_cap: 10,
          host_allowlist: ['example.com'],
        })
      }
      if (path.endsWith('/auth/login')) {
        const body = JSON.parse(String(init?.body)) as { password: string }
        if (body.password !== 'demo-password') {
          return json({ detail: 'Incorrect email or password' }, 401)
        }
        return json({
          access_token: 'token-1',
          token_type: 'bearer',
          expires_in: 1800,
        })
      }
      if (path.endsWith('/status')) {
        return json(operational)
      }
      if (path.includes('/incidents')) {
        return json(noIncidents)
      }
      if (path.endsWith('/monitors')) {
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-1')
        return json([])
      }
      return json(checks)
    }),
  )

  render(<App />)
  expect(await screen.findByText('Status · Demo')).toBeInTheDocument()
  expect(screen.queryByText(/demo@example.com/)).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Status' })).toHaveAttribute('aria-pressed', 'true')
  fireEvent.click(screen.getByRole('button', { name: 'Admin' }))
  expect(screen.getByRole('button', { name: 'Admin' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText(/demo@example.com/)).toBeInTheDocument()
  expect(screen.getByText(/demo-password/)).toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'demo@example.com' },
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'wrong-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Incorrect email or password',
  )
  fireEvent.click(screen.getByRole('button', { name: 'Fill demo login' }))
  expect(screen.getByLabelText('Password')).toHaveValue('demo-password')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(sessionStorage.getItem('status-monitor-token')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
  expect(await screen.findByRole('heading', { name: 'Admin' })).toBeInTheDocument()
  expect(sessionStorage.getItem('status-monitor-token')).toBe('token-1')
  expect(await screen.findByText('No monitors yet.')).toBeInTheDocument()
  const confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true)
  vi.stubGlobal('confirm', confirm)
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Unsaved name' } })
  fireEvent.click(screen.getByRole('button', { name: 'Simulator' }))
  expect(screen.getByLabelText('Name')).toHaveValue('Unsaved name')
  fireEvent.click(screen.getByRole('button', { name: 'Log out' }))
  expect(confirm).toHaveBeenCalledTimes(2)
  expect(sessionStorage.getItem('status-monitor-token')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Admin' }))
  expect(screen.getByRole('heading', { name: 'Admin login' })).toBeInTheDocument()
})

test('shows a fallback when login validation detail is not a string', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const path = String(url)
      if (path.endsWith('/auth/login')) {
        return json(
          { detail: [{ loc: ['body', 'password'], msg: 'too long', type: 'string_too_long' }] },
          422,
        )
      }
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
  fireEvent.click(await screen.findByRole('button', { name: 'Admin' }))
  fireEvent.change(screen.getByLabelText('Email'), {
    target: { value: 'demo@example.com' },
  })
  fireEvent.change(screen.getByLabelText('Password'), {
    target: { value: 'demo-password' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }))
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Incorrect email or password',
  )
  expect(screen.getByRole('heading', { name: 'Admin login' })).toBeInTheDocument()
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

test('can pause and resume the train without reloading the dashboard', async () => {
  const fetch = vi.fn(async (url: string) =>
    url.includes('/incidents') ? json(noIncidents) : json({ ...operational, monitors: [] }),
  )
  vi.stubGlobal('fetch', fetch)
  render(<App />)
  await screen.findByText('No active incidents.')
  const before = fetch.mock.calls.length
  const pause = screen.getByRole('button', { name: 'Pause train animation' })
  fireEvent.click(pause)
  expect(pause.closest('.scene')).toHaveClass('paused')
  fireEvent.click(screen.getByRole('button', { name: 'Play train animation' }))
  expect(pause.closest('.scene')).not.toHaveClass('paused')
  expect(fetch).toHaveBeenCalledTimes(before)
})

test('keeps the previous results visible on a failed refresh, then recovers', async () => {
  let ready = true
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/status')) return ready ? json(operational) : json({}, 503)
    if (url.includes('/incidents')) return json(noIncidents)
    return json(checks)
  }))
  render(<App />)
  await screen.findByText('All systems operational')
  ready = false
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed')
  expect(screen.queryByText('All systems operational')).not.toBeInTheDocument()
  expect(screen.getByText('api.example.com')).toBeVisible()
  ready = true
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByText('All systems operational')).toBeVisible()
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

test('uses exact snapshot counts even if the recent log is shorter, and changes views locally', async () => {
  const summary = {
    ...operational, monitors: [{
      ...operational.monitors[0], last_checked_at: operational.generated_at,
      checks_24h: 25, checks_7d: 40, uptime_24h: 96, uptime_7d: 97.5,
      covered_slots_24h: 12, covered_slots_7d: 31,
    }],
  }
  const fetch = vi.fn(async (url: string) => {
    if (url.endsWith('/status')) return json(summary)
    if (url.includes('/incidents')) return json(noIncidents)
    return json(checks)
  })
  vi.stubGlobal('fetch', fetch)
  render(<App />)
  await screen.findByText('No active incidents.')
  expect(screen.getByText('25 checks')).toBeVisible()
  expect(screen.getByText('40 checks')).toBeVisible()
  expect(screen.getByText('4.17%')).toBeVisible()
  expect(screen.getByText('12/288')).toBeVisible()
  expect(screen.getByText('31/' + (2016).toLocaleString())).toBeVisible()
  expect(screen.getByText(/API read/)).toBeVisible()
  const requests = fetch.mock.calls.length
  fireEvent.click(screen.getByRole('button', { name: 'Timeline' }))
  expect(screen.getByText(/Partial history/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: '24 hours' }))
  expect(screen.getByText('1 of 2 passed')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Cards' }))
  expect(screen.getByText('25 checks')).toBeVisible()
  expect(fetch).toHaveBeenCalledTimes(requests)
})

test.each(['open', 'resolved'])('retains the other incident list if %s fails', async state => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/status')) return json(operational)
    if (url.includes('state=' + state)) return json({}, 500)
    if (url.includes('/incidents')) return json(noIncidents)
    return json(checks)
  }))
  render(<App />)
  const alert = await screen.findByRole('alert')
  expect(alert).toHaveTextContent(state === 'open' ? 'Active incidents' : 'Resolved incidents')
  expect(screen.getByText(state === 'open' ? 'No resolved incidents.' : 'No active incidents.')).toBeVisible()
})

test('opens a simulation during a slow start and keeps the selected step after loading', async () => {
  vi.useFakeTimers()
  let finish!: (res: Response) => void
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url.endsWith('/status')) return new Promise<Response>(resolve => { finish = resolve })
    if (url.includes('/incidents')) return json(noIncidents)
    return json(checks)
  }))
  render(<App />)
  await act(async () => vi.advanceTimersByTimeAsync(2000))
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  await act(async () => finish(json(operational)))
  expect(screen.getByText(/First failure/)).toBeVisible()
  expect(screen.getByText('All systems operational')).toBeVisible()
})

test('runs the standalone simulator without fetching status, public config or admin data', () => {
  history.replaceState(null, '', '#simulate')
  const fetch = vi.fn()
  vi.stubGlobal('fetch', fetch)
  const { container, unmount } = render(<App />)
  const scene = container.querySelector('.scene')
  expect(scene).toHaveAttribute('data-signal', 'clear')
  fireEvent.click(screen.getByRole('button', { name: 'Show nighttime train' }))
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  expect(scene).toHaveAttribute('data-signal', 'caution')
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  expect(scene).toHaveAttribute('data-signal', 'stop')
  expect(screen.getByRole('heading', { name: 'Incident opened' })).toBeVisible()
  fireEvent.change(screen.getByLabelText('Open after'), { target: { value: '3' } })
  expect(scene).toHaveAttribute('data-signal', 'caution')
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  expect(scene).toHaveAttribute('data-signal', 'clear')
  expect(screen.getByText('Back online')).toBeVisible()
  unmount()
  render(<App />)
  expect(screen.getByRole('button', { name: 'Show daytime train' })).toBeVisible()
  expect(fetch).not.toHaveBeenCalled()
})

test('plays a rate limit once, pauses and resets the playback when changing scenario', async () => {
  vi.useFakeTimers()
  history.replaceState(null, '', '#simulate')
  vi.stubGlobal('fetch', vi.fn())
  render(<App />)
  const choose = screen.getByLabelText('Scenario')
  fireEvent.change(choose, { target: { value: 'limit' } })
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  await act(async () => vi.advanceTimersByTimeAsync(3200))
  expect(screen.getByText(/rate-limited the request/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Pause' }))
  await act(async () => vi.advanceTimersByTimeAsync(7000))
  expect(screen.getByText('First failure')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  expect(screen.getByText('Back online')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Open after'), { target: { value: '1' } })
  expect(screen.getByText(/5 minutes, from/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Previous check' }))
  expect(screen.getByText('Incident opened')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  fireEvent.change(choose, { target: { value: 'gap' } })
  await act(async () => vi.advanceTimersByTimeAsync(3200))
  expect(screen.getByText('Service reachable')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  for (let i = 0; i < 3; i++) await act(async () => vi.advanceTimersByTimeAsync(3200))
  expect(screen.getByText('Status unknown')).toBeVisible()
  expect(screen.getByText('1 of 1')).toBeVisible()
  expect(screen.getByText('None')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Replay' })).toBeVisible()
  expect(fetch).not.toHaveBeenCalled()
})
