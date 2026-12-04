import type { CheckPage, IncidentPage, PublicConfig, StatusResponse } from './types.ts'

const DEFAULT_API_BASE_URL = 'http://127.0.0.1:8000'

export function apiBaseUrl(): string {
  const configured = import.meta.env.VITE_API_BASE_URL?.trim()
  const base = configured ? configured : DEFAULT_API_BASE_URL
  return base.replace(/\/$/, '')
}

export function apiUrl(path: string): string {
  return `${apiBaseUrl()}${path}`
}

async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(apiUrl(path), { signal })
  if (!response.ok) {
    throw new Error(`Request failed (${response.status})`)
  }
  return (await response.json()) as T
}

export function fetchConfig(signal?: AbortSignal): Promise<PublicConfig> {
  return getJson<PublicConfig>('/config', signal)
}

export function fetchStatus(signal?: AbortSignal): Promise<StatusResponse> {
  return getJson<StatusResponse>('/status', signal)
}

export function fetchRecentChecks(
  monitorId: number,
  signal?: AbortSignal,
): Promise<CheckPage> {
  return getJson<CheckPage>(`/monitors/${monitorId}/checks?limit=24`, signal)
}

export function fetchIncidents(
  query: string,
  signal?: AbortSignal,
): Promise<IncidentPage> {
  return getJson<IncidentPage>(`/incidents?${query}`, signal)
}
