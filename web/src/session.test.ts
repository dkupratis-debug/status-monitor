import { afterEach, expect, test, vi } from 'vitest'

async function freshSession() {
  vi.resetModules()
  return import('./session.ts')
}

afterEach(() => {
  vi.restoreAllMocks()
  sessionStorage.clear()
})

test('normal sessions still read, save and clear browser-session tokens', async () => {
  const { readToken, saveToken, clearToken } = await freshSession()
  expect(readToken()).toBeNull()
  saveToken('synthetic-token')
  expect(readToken()).toBe('synthetic-token')
  expect(sessionStorage.getItem('status-monitor-token')).toBe('synthetic-token')
  clearToken()
  expect(readToken()).toBeNull()
  expect(sessionStorage.getItem('status-monitor-token')).toBeNull()
})

test('blocked session storage does not crash initial page load', async () => {
  const { readToken } = await freshSession()
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('Storage blocked', 'SecurityError')
  })
  expect(readToken()).toBeNull()
})

test('a failed storage write keeps the new token in memory instead of reading an older stored token', async () => {
  const { readToken, saveToken, clearToken } = await freshSession()
  sessionStorage.setItem('status-monitor-token', 'synthetic-old-token')
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('Storage full', 'QuotaExceededError')
  })
  expect(() => saveToken('synthetic-new-token')).not.toThrow()
  expect(readToken()).toBe('synthetic-new-token')
  clearToken()
  expect(readToken()).toBeNull()
})

test('a blocked removal still clears the current in-memory session', async () => {
  const { readToken, saveToken, clearToken } = await freshSession()
  saveToken('synthetic-token')
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
    throw new DOMException('Storage blocked', 'SecurityError')
  })
  expect(() => clearToken()).not.toThrow()
  expect(readToken()).toBeNull()
})
