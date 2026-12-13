import { useEffect, useRef, useState, type FormEvent } from 'react'
import { apiUrl, requestWithDeadline } from './api.ts'
import { messageFromDetail } from './errors.ts'
import { STATUS_TIMEOUT_MS } from './useDashboard.ts'
import type { PublicConfig } from './types.ts'
import './admin.css'

export function Login({
  onSuccess,
  demo,
}: {
  demo?: PublicConfig | null
  onSuccess: (token: string) => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setBusy(true)
    setError(null)
    try {
      const { response, body } = await requestWithDeadline(controller.signal, STATUS_TIMEOUT_MS, async (signal) => {
        const response = await fetch(apiUrl('/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
          signal,
        })
        const body: unknown = await response.json().catch(() => null)
        return { response, body }
      })
      if (controller.signal.aborted) return
      if (!response.ok) {
        const fallback = response.status >= 500 ? 'Login unavailable. Try again.' : 'Incorrect email or password'
        setError(messageFromDetail(body, fallback))
      } else if (
        body && typeof body === 'object' && 'access_token' in body &&
        typeof body.access_token === 'string' && body.access_token.trim()
      ) {
        onSuccess(body.access_token)
      } else {
        setError('The login response was incomplete. Try again.')
      }
    } catch {
      if (!controller.signal.aborted) setError('Could not log in. Check your connection and try again.')
    } finally {
      pending.current = null
      setBusy(false)
    }
  }

  return (
    <form className="admin-form admin-login" aria-labelledby="login-heading" onSubmit={submit}>
      <div className="login-intro">
        <h1 id="login-heading">Admin login</h1>
        <p>Manage monitors, add public incident notes and resolve outages.</p>
        {demo?.demo_mode && demo.demo_email && demo.demo_password && (
          <button type="button" className="demo-fill" disabled={busy} onClick={() => {
            setEmail(demo.demo_email ?? '')
            setPassword(demo.demo_password ?? '')
            setError(null)
          }}>
            Fill demo login
          </button>
        )}
      </div>
      <label>
        Email
        <input
          type="email"
          autoComplete="username"
          disabled={busy}
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          required
        />
      </label>
      <label>
        Password
        <input
          type="password"
          autoComplete="current-password"
          disabled={busy}
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </label>
      {error === null ? null : (
        <p className="admin-alert" role="alert">
          {error}
        </p>
      )}
      <button type="submit" disabled={busy}>{busy ? 'Logging in…' : 'Log in'}</button>
    </form>
  )
}
