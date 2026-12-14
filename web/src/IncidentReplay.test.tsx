import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { IncidentReplay, Simulator } from './IncidentReplay.tsx'
import { replaySettings } from './replayModel.ts'

const theme = { night: false, toggle: vi.fn() }

afterEach(() => {
  cleanup()
  history.replaceState(null, '', location.pathname)
  vi.unstubAllGlobals()
})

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

test('compares full outcomes and jumps to a decision even with playback paused at the start', () => {
  render(<Simulator theme={theme} />)
  const first = screen.getByRole('button', { name: /1 failure Opened at 09:05/ })
  const second = screen.getByRole('button', { name: /2 failures Opened at 09:10/ })
  const third = screen.getByRole('button', { name: /3 failures No incident/ })
  expect(second).toHaveAttribute('aria-pressed', 'true')
  expect(second).toHaveTextContent('Start 09:05 · 5 min delay')
  expect(second).toHaveTextContent('Resolved at 09:15')
  fireEvent.click(first)
  expect(first).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByLabelText('Open after')).toHaveValue('1')
  expect(screen.getByText('Incident opened')).toBeVisible()
  expect(screen.getByRole('button', { name: /Check 2,/ })).toHaveAttribute('aria-current', 'step')
  fireEvent.click(third)
  expect(screen.getByText('Back online')).toBeVisible()
  expect(screen.getByRole('button', { name: /Check 4,/ })).toHaveAttribute('aria-current', 'step')
})

test('a sustained failure triggers three different opening times with one common start', () => {
  history.replaceState(null, '', '#simulate?scenario=sustained&step=3&threshold=3')
  render(<Simulator theme={theme} />)
  expect(screen.getByText('Incident opened')).toBeVisible()
  expect(screen.getAllByText(/Start 09:05 ·/)).toHaveLength(3)
  const third = screen.getByRole('button', { name: /3 failures Opened at 09:15/ })
  expect(third).toHaveAttribute('aria-pressed', 'true')
  expect(third).toHaveTextContent('10 min delay')
  expect(third).toHaveTextContent('Still open at 09:15')
  fireEvent.change(screen.getByLabelText('Open after'), { target: { value: '2' } })
  expect(screen.getByText('Incident ongoing')).toBeVisible()
  fireEvent.change(screen.getByLabelText('Scenario'), { target: { value: 'gap' } })
  expect(screen.getAllByText('No incident')).toHaveLength(3)
  fireEvent.click(screen.getByRole('button', { name: /1 failure No incident/ }))
  expect(screen.getByText('Status unknown')).toBeVisible()
})

test('copies a paused, reproducible scenario without carrying through unrelated URL data', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  history.replaceState(null, '', '?other=ignore#simulate?scenario=limit&step=1&threshold=1&extra=skip')
  const { unmount } = render(<Simulator theme={theme} />)
  fireEvent.click(screen.getByRole('button', { name: 'Play' }))
  fireEvent.click(screen.getByRole('button', { name: 'Copy scenario link' }))
  expect(await screen.findByText('Link copied.')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Play' })).toBeVisible()
  const link = location.origin + location.pathname + '#simulate?scenario=limit&step=1&threshold=1'
  expect(writeText).toHaveBeenCalledWith(link)
  fireEvent.click(screen.getByRole('button', { name: 'Next check' }))
  expect(screen.queryByText('Link copied.')).not.toBeInTheDocument()
  unmount()
  history.replaceState(null, '', link)
  render(<Simulator theme={theme} />)
  expect(screen.getByLabelText('Open after')).toHaveValue('1')
  expect(screen.getByText('Incident opened')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Check 2, 09:05, HTTP 429' })).toHaveAttribute('aria-current', 'step')
})

test('offers a selected link for manual copying when clipboard access fails', async () => {
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error()) } })
  render(<Simulator theme={theme} />)
  fireEvent.click(screen.getByRole('button', { name: 'Copy scenario link' }))
  const input = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Scenario link' })
  expect(input).toHaveValue(location.origin + location.pathname + '#simulate?scenario=outage&step=0&threshold=2')
  expect(input).toHaveFocus()
  expect(input.selectionStart).toBe(0)
  expect(input.selectionEnd).toBe(input.value.length)
})

test('ignores invalid settings, prototype names and simulator hashes in the inline replay', () => {
  for (const hash of ['#simulate', '#simulate?scenario=__proto__&step=-1&threshold=4',
    '#simulate?scenario=constructor&step=4&threshold=1.0', '#other?scenario=gap&step=2&threshold=1']) {
    expect(replaySettings(hash)).toEqual({ scenario: 'outage', step: 0, threshold: 2 })
  }
  history.replaceState(null, '', '#simulate?scenario=gap&step=3&threshold=1')
  render(<IncidentReplay />)
  fireEvent.click(screen.getByText('Replay an incident'))
  expect(screen.getByText(/Service reachable/)).toBeVisible()
  expect(screen.queryByText('Copy scenario link')).not.toBeInTheDocument()
})
