import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { CheckTrace } from './CheckTrace.tsx'

afterEach(cleanup)

const latest = { id: 2, ok: true, status_code: 200, latency_ms: 120, checked_at: '2026-12-11T10:00:00Z' }
const timeout = { id: 1, ok: false, status_code: null, latency_ms: null, checked_at: '2026-12-11T09:00:00Z' }

test('keeps missing latency distinct from a fast response', () => {
  render(<CheckTrace name="API" checks={[latest, timeout]} />)
  const slider = screen.getByRole('slider')
  expect(slider).toHaveValue('1')
  fireEvent.change(slider, { target: { value: '0' } })
  expect(slider).toHaveAttribute('aria-valuetext', expect.stringContaining('Failed, No HTTP response'))
  expect(screen.getByText(/No HTTP response/)).not.toHaveTextContent('0 ms')
})

test('does not offer a slider for an empty log or single observation', () => {
  const { rerender } = render(<CheckTrace name="API" checks={[]} />)
  expect(screen.queryByRole('slider')).toBeNull()
  rerender(<CheckTrace name="API" checks={[latest]} />)
  expect(screen.getByText(/HTTP 200/)).toBeVisible()
  expect(screen.queryByRole('slider')).toBeNull()
})

test('jumps straight to a failure and back to the latest saved check', () => {
  render(<CheckTrace name="API" checks={[latest, timeout]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Last failure' }))
  expect(screen.getByRole('slider')).toHaveValue('0')
  fireEvent.click(screen.getByRole('button', { name: 'Latest check' }))
  expect(screen.getByRole('slider')).toHaveValue('1')
})
