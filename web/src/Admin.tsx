import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { apiUrl } from './api.ts'
import { messageFromDetail } from './errors.ts'
import type { Incident, IncidentPage } from './types.ts'

type StoredMonitor = {
  id: number
  name: string
  url: string
  enabled: boolean
  interval_seconds: number
  seeded: boolean
}

export function Admin({ token }: { token: string }) {
  const [monitors, setMonitors] = useState<StoredMonitor[] | null>(null)
  const [incidents, setIncidents] = useState<Incident[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')

  const load = useCallback(async () => {
    const headers = { Authorization: `Bearer ${token}` }
    const [monitorResponse, incidentResponse] = await Promise.all([
      fetch(apiUrl('/monitors'), { headers }),
      fetch(apiUrl('/incidents?limit=20'), { headers }),
    ])
    if (!monitorResponse.ok || !incidentResponse.ok) {
      throw new Error('The admin dashboard could not load.')
    }
    const monitorBody = (await monitorResponse.json()) as StoredMonitor[]
    const page = (await incidentResponse.json()) as IncidentPage
    return { monitors: monitorBody, incidents: page.incidents }
  }, [token])

  useEffect(() => {
    const controller = new AbortController()

    async function run() {
      try {
        const loaded = await load()
        if (!controller.signal.aborted) {
          setMonitors(loaded.monitors)
          setIncidents(loaded.incidents)
        }
      } catch {
        if (!controller.signal.aborted) {
          setError('The admin dashboard could not load.')
        }
      }
    }

    void run()
    return () => {
      controller.abort()
    }
  }, [load])

  async function refresh() {
    const loaded = await load()
    setMonitors(loaded.monitors)
    setIncidents(loaded.incidents)
  }

  async function createMonitor(event: FormEvent) {
    event.preventDefault()
    setError(null)
    const response = await fetch(apiUrl('/monitors'), {
      method: 'POST',
      headers: authHeaders(token),
      body: JSON.stringify({ name, url }),
    })
    if (!response.ok) {
      setError(await errorDetail(response, 'Could not create the monitor.'))
      return
    }
    setName('')
    setUrl('')
    await refresh()
  }

  async function setEnabled(monitor: StoredMonitor, enabled: boolean) {
    setError(null)
    const response = await fetch(apiUrl(`/monitors/${monitor.id}`), {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ enabled }),
    })
    if (!response.ok) {
      setError(await errorDetail(response, 'Could not update the monitor.'))
      return
    }
    await refresh()
  }

  async function remove(monitor: StoredMonitor) {
    setError(null)
    const response = await fetch(apiUrl(`/monitors/${monitor.id}`), {
      method: 'DELETE',
      headers: authHeaders(token),
    })
    if (!response.ok) {
      setError(await errorDetail(response, 'Could not delete the monitor.'))
      return
    }
    await refresh()
  }

  async function saveIncident(incident: Incident, notes: string, resolve: boolean) {
    setError(null)
    const response = await fetch(apiUrl(`/incidents/${incident.id}`), {
      method: 'PATCH',
      headers: authHeaders(token),
      body: JSON.stringify({ notes, resolve }),
    })
    if (!response.ok) {
      setError(await errorDetail(response, 'Could not update the incident.'))
      return
    }
    await refresh()
  }

  return (
    <section aria-labelledby="admin-heading">
      <h2 id="admin-heading">Admin</h2>
      {error === null ? null : (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      <form className="admin-form" onSubmit={(event) => void createMonitor(event)}>
        <h3>New monitor</h3>
        <label>
          Name
          <input value={name} onChange={(event) => setName(event.target.value)} required />
        </label>
        <label>
          URL
          <input value={url} onChange={(event) => setUrl(event.target.value)} required />
        </label>
        <button type="submit">Create monitor</button>
      </form>
      <h3>Monitors</h3>
      {monitors === null ? (
        <p role="status">Loading admin</p>
      ) : monitors.length === 0 ? (
        <p>No monitors yet.</p>
      ) : (
        <ul className="incidents">
          {monitors.map((monitor) => (
            <li key={monitor.id}>
              <p>
                <strong>{monitor.name}</strong> {monitor.url}
                {monitor.seeded ? ' Seeded.' : ''}
              </p>
              <button type="button" onClick={() => void setEnabled(monitor, !monitor.enabled)}>
                {monitor.enabled ? 'Disable' : 'Enable'}
              </button>
              <button type="button" onClick={() => void remove(monitor)}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
      <h3>Incident notes</h3>
      {incidents === null ? null : incidents.length === 0 ? (
        <p>No incidents yet.</p>
      ) : (
        <ul className="incidents">
          {incidents.map((incident) => (
            <IncidentEditor key={incident.id} incident={incident} onSave={saveIncident} />
          ))}
        </ul>
      )}
    </section>
  )
}

function IncidentEditor({
  incident,
  onSave,
}: {
  incident: Incident
  onSave: (incident: Incident, notes: string, resolve: boolean) => Promise<void>
}) {
  const [notes, setNotes] = useState(incident.notes ?? '')
  return (
    <li>
      <p>
        <strong>{incident.monitor_name}</strong> {incident.state}
      </p>
      <label>
        Notes
        <textarea value={notes} onChange={(event) => setNotes(event.target.value)} />
      </label>
      <button type="button" onClick={() => void onSave(incident, notes, false)}>
        Save notes
      </button>
      {incident.state === 'open' ? (
        <button type="button" onClick={() => void onSave(incident, notes, true)}>
          Resolve
        </button>
      ) : null}
    </li>
  )
}

function authHeaders(token: string): HeadersInit {
  return {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  }
}

async function errorDetail(response: Response, fallback: string): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  return messageFromDetail(body, fallback)
}
