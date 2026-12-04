import { useState, type FormEvent } from 'react'
import { apiUrl } from './api.ts'
import { messageFromDetail } from './errors.ts'

export function Login({
  onSuccess,
}: {
  onSuccess: (token: string) => void
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    setError(null)
    const response = await fetch(apiUrl('/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    })
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null)
      setError(messageFromDetail(body, 'Incorrect email or password'))
      return
    }
    const token = (await response.json()) as { access_token: string }
    onSuccess(token.access_token)
  }

  return (
    <form className="admin-form" onSubmit={(event) => void submit(event)}>
      <h2>Admin login</h2>
      <label>
        Email
        <input
          type="email"
          autoComplete="username"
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
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          required
        />
      </label>
      {error === null ? null : (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}
      <button type="submit">Log in</button>
    </form>
  )
}
