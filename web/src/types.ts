export type MonitorState = 'up' | 'down' | 'unknown'

export type StatusMonitor = {
  id: number
  name: string
  host: string | null
  state: MonitorState
  latency_ms: number | null
  uptime_24h: number | null
  uptime_7d: number | null
}

export type StatusResponse = {
  generated_at: string
  monitors: StatusMonitor[]
}

export type CheckRow = {
  id: number
  checked_at: string
  ok: boolean
  status_code: number | null
  latency_ms: number | null
  error: string | null
}

export type CheckPage = {
  monitor_id: number
  limit: number
  offset: number
  total: number
  checks: CheckRow[]
}
