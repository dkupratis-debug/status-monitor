import { useEffect, useRef, useState, type FormEvent } from 'react'
import { apiUrl, requestWithDeadline } from './api.ts'
import { messageFromDetail } from './errors.ts'
import type { Incident, IncidentPage } from './types.ts'
import { STATUS_TIMEOUT_MS } from './useDashboard.ts'
import './admin.css'

type StoredMonitor = {
  id: number
  name: string
  url: string
  enabled: boolean
  interval_seconds: number
  seeded: boolean
}

type AdminData = { monitors: StoredMonitor[]; incidents: Incident[] }
type AdminProps = {
  token: string
  demo?: boolean
  onDirtyChange?: (dirty: boolean) => void
}
type Change = {
  path: string
  method: 'POST' | 'PATCH' | 'DELETE'
  body?: object
  success: string
  onSaved?: () => void
}

const loginAgain = 'Your session is no longer valid. Log out, then log in again.'

async function loadAdmin(token: string, signal: AbortSignal): Promise<AdminData> {
  const headers = { Authorization: `Bearer ${token}` }
  const [monitors, incidents] = await Promise.all([
    fetch(apiUrl('/monitors'), { headers, signal, cache: 'no-store' }),
    fetch(apiUrl('/incidents?limit=20'), { headers, signal, cache: 'no-store' }),
  ])
  if (monitors.status === 401 || incidents.status === 401) throw new Error(loginAgain)
  if (!monitors.ok || !incidents.ok) throw new Error('Admin unavailable')
  const list = (await monitors.json()) as StoredMonitor[]
  const page = (await incidents.json()) as IncidentPage
  if (!Array.isArray(list) || !Array.isArray(page?.incidents)) throw new Error('Missing data')
  return { monitors: list, incidents: page.incidents }
}

export function Admin({ token, demo, onDirtyChange }: AdminProps) {
  const [data, setData] = useState<AdminData | null>(null)
  const [phase, setPhase] = useState<'loading' | 'saving' | 'ready' | 'stale'>('loading')
  const [attempt, setAttempt] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [drafts, setDrafts] = useState<Record<number, string>>({})
  const pending = useRef<AbortController | null>(null)
  const dirty = Boolean(name || url) || Object.keys(drafts).length > 0

  useEffect(() => () => pending.current?.abort(), [])

  useEffect(() => {
    onDirtyChange?.(dirty)
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    const controller = new AbortController()
    requestWithDeadline(controller.signal, STATUS_TIMEOUT_MS, (signal) => loadAdmin(token, signal))
      .then((loaded) => {
        if (controller.signal.aborted) return
        setData(loaded)
        setPhase('ready')
      })
      .catch((reason) => {
        if (controller.signal.aborted) return
        setError(reason instanceof Error && reason.message === loginAgain
          ? loginAgain
          : 'Could not load current data. Refresh to try again.')
        setPhase('stale')
      })
    return () => controller.abort()
  }, [attempt, token])

  function refresh() {
    setError(null)
    setPhase('loading')
    setAttempt((previous) => previous + 1)
  }

  async function change({ path, method, body, success, onSaved }: Change) {
    if (phase !== 'ready' || pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setPhase('saving')
    setError(null)
    setSuccess(null)
    try {
      const failure = await requestWithDeadline(controller.signal, STATUS_TIMEOUT_MS, async (signal) => {
        const response = await fetch(apiUrl(path), {
          method,
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal,
        })
        if (response.ok) return null
        if (response.status === 401) return loginAgain
        return messageFromDetail(await response.json().catch(() => null), 'Could not save the change.')
      })
      if (controller.signal.aborted) return
      if (failure) {
        setError(failure)
        setPhase('ready')
        return
      }
      // The write is confirmed. Retrying a failed refresh must only repeat the reads.
      onSaved?.()
      setSuccess(success)
      refresh()
    } catch {
      if (controller.signal.aborted) return
      setError('Could not confirm the change. Refresh and check the list before trying again.')
      setPhase('stale')
    } finally {
      pending.current = null
    }
  }

  function createMonitor(event: FormEvent) {
    event.preventDefault()
    void change({
      path: '/monitors', method: 'POST', body: { name: name.trim(), url: url.trim() },
      success: 'Monitor created.',
      onSaved() {
        setName('')
        setUrl('')
      },
    })
  }

  function remove(monitor: StoredMonitor) {
    if (monitor.seeded && demo !== false) return
    if (!window.confirm(`Delete “${monitor.name}” and all its checks and incidents? This cannot be undone.`)) return
    void change({ path: `/monitors/${monitor.id}`, method: 'DELETE', success: 'Monitor deleted.' })
  }

  function edit(id: number, value?: string) {
    setDrafts((previous) => {
      const next = { ...previous }
      if (value === undefined) delete next[id]
      else next[id] = value
      return next
    })
  }

  function save(incident: Incident, resolve: boolean) {
    const notes = drafts[incident.id]
    void change({
      path: `/incidents/${incident.id}`, method: 'PATCH', body: { notes, resolve },
      success: resolve ? 'Incident resolved.' : 'Notes saved.',
      onSaved() {
        edit(incident.id)
        if (notes === undefined) return
        // Show confirmed text even if the following refresh fails.
        setData((current) => current && ({
          ...current,
          incidents: current.incidents.map((row) => row.id === incident.id ? { ...row, notes } : row),
        }))
      },
    })
  }

  const locked = phase !== 'ready'
  const loading = phase === 'loading'
  const orphaned = Object.keys(drafts).map(Number).filter((id) => !data?.incidents.some((row) => row.id === id))

  return (
    <section className="admin-panel" aria-labelledby="admin-heading">
      <div className="admin-row">
        <h1 id="admin-heading">Admin</h1>
        <button type="button" disabled={loading || phase === 'saving'} onClick={() => {
          setSuccess(null)
          refresh()
        }}>Refresh</button>
      </div>
      <div role="status" className="admin-feedback">
        {success}
        {loading ? <span>Loading admin</span> : phase === 'saving' ? <span>Saving…</span> : null}
      </div>
      {error && <p className="admin-alert" role="alert">{error}</p>}
      <form className="admin-form monitor-form" onSubmit={createMonitor}>
        <h3>New monitor</h3>
        <label>
          Name
          <input value={name} maxLength={200} disabled={locked} onChange={(event) => setName(event.target.value)} required />
        </label>
        <label>
          URL
          <input type="url" placeholder="https://example.com" value={url} maxLength={2048}
            disabled={locked} onChange={(event) => setUrl(event.target.value)} required />
        </label>
        <button type="submit" disabled={locked}>Create monitor</button>
      </form>
      {data && (
        <div className="admin-columns">
          <section>
            <h3>Monitors</h3>
            {data.monitors.length === 0 ? <p className="admin-empty">No monitors yet.</p> : (
              <ul className="incidents">
                {data.monitors.map((monitor) => {
                  const hasDraft = data.incidents.some((row) => row.monitor_id === monitor.id && row.id in drafts)
                  return (
                    <li key={monitor.id}>
                      <div className="admin-row">
                        <strong>{monitor.name}</strong>
                        <span className={monitor.enabled ? 'state up' : 'state'}>
                          {monitor.enabled ? 'Enabled' : 'Disabled'}
                        </span>
                      </div>
                      <p className="host">{monitor.url}</p>
                      <div className="admin-actions" role="group" aria-label={monitor.name}>
                        <button type="button" disabled={locked} onClick={() => void change({
                          path: `/monitors/${monitor.id}`, method: 'PATCH', body: { enabled: !monitor.enabled },
                          success: monitor.enabled ? 'Monitor disabled.' : 'Monitor enabled.',
                        })}>
                          {monitor.enabled ? 'Disable' : 'Enable'}
                        </button>
                        {monitor.seeded && demo !== false ? (
                          <span>Seeded</span>
                        ) : hasDraft ? (
                          <span>Save or discard notes before deleting.</span>
                        ) : (
                          <button type="button" className="admin-delete" disabled={locked} onClick={() => remove(monitor)}>
                            Delete
                          </button>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
          <section>
            <h3>Incident notes</h3>
            {data.incidents.length === 0 && <p className="admin-empty">No incidents yet.</p>}
            <ul className="incidents">
              {orphaned.map((id) => (
                <li key={id}>
                  <p>Incident #{id} left the latest 20 results. Copy your draft before discarding it.</p>
                  <textarea aria-label="Unsaved notes" readOnly value={drafts[id]} />
                  <button type="button" onClick={() => edit(id)}>Discard draft</button>
                </li>
              ))}
              {data.incidents.map((incident) => {
                const { id, monitor_name, started_at, state, notes } = incident
                const modified = id in drafts
                return (
                  <li key={id}>
                    <div className="admin-row">
                      <strong>{monitor_name}</strong>
                      <span className={state === 'open' ? 'state down' : 'state'}>{state}</span>
                    </div>
                    <time dateTime={started_at}>{new Date(started_at).toLocaleString()}</time>
                    <label>
                      Notes
                      <textarea value={drafts[id] ?? notes ?? ''} rows={3} maxLength={2000}
                        aria-describedby={`note-${id}`} disabled={phase === 'saving'}
                        onChange={({ target }) => edit(id, target.value === (notes ?? '') ? undefined : target.value)} />
                    </label>
                    <p id={`note-${id}`}>{modified && <strong>Unsaved · </strong>}Saved notes are public.</p>
                    <div className="admin-actions" role="group" aria-label={`Incident ${id}`}>
                      <button type="button" disabled={locked || !modified} onClick={() => save(incident, false)}>
                        Save notes
                      </button>
                      {state === 'open' && (
                        <button type="button" disabled={locked} onClick={() => save(incident, true)}>Resolve</button>
                      )}
                      {modified && (
                        <button type="button" disabled={phase === 'saving'} onClick={() => edit(id)}>Discard draft</button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        </div>
      )}
    </section>
  )
}
