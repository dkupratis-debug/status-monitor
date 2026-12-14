export type MonitorState = 'up' | 'down' | 'unknown'

export type OpenIncident = {
  id: number
  started_at: string
}

export type Observation = Omit<CheckRow, 'id'>
export type TimelineBucket = {
  checks: number
  passed: number
  covered_slots: number
  p95_ms: number | null
  latest: Observation | null
  latest_failure: Observation | null
}

export type StatusMonitor = {
  id: number
  name: string
  host: string | null
  state: MonitorState
  last_checked_at?: string | null
  latency_ms: number | null
  uptime_24h: number | null
  uptime_7d: number | null
  checks_24h?: number
  checks_7d?: number
  covered_slots_24h?: number
  covered_slots_7d?: number
  timeline_24h?: TimelineBucket[]
  timeline_7d?: TimelineBucket[]
  open_incident: OpenIncident | null
}

export type Incident = {
  id: number
  monitor_id: number
  monitor_name: string
  host: string | null
  started_at: string
  resolved_at: string | null
  notes?: string | null
  state: 'open' | 'resolved'
}

export type PublicConfig = {
  demo_mode: boolean
  demo_email: string | null
  demo_password: string | null
  monitor_cap: number | null
  host_allowlist: string[]
}

export type IncidentPage = {
  limit: number
  offset: number
  total: number
  incidents: Incident[]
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
}

export type CheckPage = {
  monitor_id: number
  limit: number
  offset: number
  total: number
  checks: CheckRow[]
}
