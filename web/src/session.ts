const TOKEN_KEY = 'status-monitor-token'

// If browser storage is blocked, keep this page's session in memory. Failed
// writes/removals must not make a later read restore an older stored token.
let memoryToken: string | null = null
let memoryOnly = false

export function readToken(): string | null {
  if (memoryOnly) return memoryToken
  try {
    memoryToken = sessionStorage.getItem(TOKEN_KEY)
  } catch {
    memoryOnly = true
  }
  return memoryToken
}

export function saveToken(token: string): void {
  memoryToken = token
  try {
    sessionStorage.setItem(TOKEN_KEY, token)
    memoryOnly = false
  } catch {
    memoryOnly = true
  }
}

export function clearToken(): void {
  memoryToken = null
  try {
    sessionStorage.removeItem(TOKEN_KEY)
    memoryOnly = false
  } catch {
    memoryOnly = true
  }
}
