import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { IncidentReplay } from './IncidentReplay.tsx'

afterEach(cleanup)

test('walks through a simulated outage from the first failure through recovery', () => {
  render(<IncidentReplay />)
  const summary = screen.getByText('Replay an incident')
  expect(summary.closest('details')).not.toHaveAttribute('open')
  expect(summary).toHaveTextContent('Simulation')
  fireEvent.click(summary)
  const next = screen.getByRole('button', { name: 'Next check' })
  expect(screen.getByText(/Service reachable/)).toBeVisible()
  fireEvent.click(next)
  expect(screen.getByText(/First failure/)).toBeVisible()
  fireEvent.click(next)
  expect(screen.getByText(/Incident opened/)).toBeVisible()
  expect(screen.getByText(/first failure at 09:05/)).toBeVisible()
  fireEvent.click(next)
  expect(screen.getByText(/Incident resolved/)).toBeVisible()
  expect(screen.getByText(/10 minutes/)).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
  expect(screen.getByText(/Service reachable/)).toBeVisible()
})

test('selects any recorded step by its time and response code', () => {
  render(<IncidentReplay />)
  fireEvent.click(screen.getByText('Replay an incident'))
  const third = screen.getByRole('button', { name: 'Check 3, 09:10, HTTP 503' })
  fireEvent.click(third)
  expect(third).toHaveAttribute('aria-current', 'step')
  expect(screen.getByText(/Incident opened/)).toBeVisible()
})
