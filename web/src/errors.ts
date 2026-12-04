export function messageFromDetail(body: unknown, fallback: string): string {
  if (typeof body !== 'object' || body === null || !('detail' in body)) {
    return fallback
  }
  const detail = body.detail
  return typeof detail === 'string' && detail !== '' ? detail : fallback
}
