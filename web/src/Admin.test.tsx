import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, test, vi } from 'vitest'
import { Admin } from './Admin.tsx'
import { Login } from './Login.tsx'

const monitor = {
  id: 7, name: 'Station', url: 'https://example.com', enabled: true, seeded: true, interval_seconds: 300,
}
const incident = {
  id: 42, monitor_id: 7, monitor_name: 'Station', started_at: '2026-12-09T13:00:00Z',
  state: 'open', notes: 'Checking',
}

function mockAdmin(seeded = true) {
  const write = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }))
  const monitors = vi.fn(async () => Response.json([{ ...monitor, seeded }]))
  const incidents = vi.fn(async () => Response.json({ incidents: [incident] }))
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    if (options.method) return write(url, options)
    return url.endsWith('/monitors') ? monitors() : incidents()
  }))
  return { write, monitors, incidents }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('login handles an interrupted request and ignores duplicate submits', async () => {
  const request = vi.fn().mockRejectedValue(new Error('offline'))
  vi.stubGlobal('fetch', request)
  const onSuccess = vi.fn()
  render(<Login onSuccess={onSuccess} />)
  const form = screen.getByRole('form', { name: 'Admin login' })
  fireEvent.submit(form)
  fireEvent.submit(form)
  expect(await screen.findByRole('alert')).toHaveTextContent('Check your connection')
  expect(request).toHaveBeenCalledTimes(1)
  expect(onSuccess).not.toHaveBeenCalled()
  expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled()
})

test('demo protects seeded monitors and preserves a draft through an unrelated change', async () => {
  const { write } = mockAdmin()
  const dirty = vi.fn()
  render(<Admin token="example" demo onDirtyChange={dirty} />)
  const notes = await screen.findByLabelText('Notes')
  expect(screen.queryByText('Delete')).not.toBeInTheDocument()
  fireEvent.change(notes, { target: { value: 'Draft' } })
  expect(dirty).toHaveBeenLastCalledWith(true)
  fireEvent.click(screen.getByText('Disable'))
  await waitFor(() => expect(screen.getByText('Save notes')).toBeEnabled())
  expect(notes).toHaveValue('Draft')
  expect(write).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Discard draft'))
  expect(notes).toHaveValue('Checking')
  expect(dirty).toHaveBeenLastCalledWith(false)
})

test('an uncertain write keeps text for recovery and requires a read before retry', async () => {
  const { write } = mockAdmin(false)
  write.mockRejectedValueOnce(new Error('offline'))
  render(<Admin token="example" demo />)
  const notes = await screen.findByLabelText('Notes')
  fireEvent.change(notes, { target: { value: 'Pending repair' } })
  expect(screen.queryByText('Delete')).not.toBeInTheDocument()
  fireEvent.click(screen.getByText('Save notes'))
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not confirm')
  expect(screen.getByText('Save notes')).toBeDisabled()
  fireEvent.click(screen.getByText('Refresh'))
  await waitFor(() => expect(screen.getByText('Save notes')).toBeEnabled())
  expect(notes).toHaveValue('Pending repair')
  expect(write).toHaveBeenCalledTimes(1)
})

test('a successful creation followed by a failed reload retries only the reads', async () => {
  const { write, monitors } = mockAdmin()
  render(<Admin token="example" demo />)
  await screen.findByText('Disable')
  monitors.mockRejectedValueOnce(new Error('offline'))
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Platform' } })
  fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'https://example.org' } })
  const create = screen.getByText('Create monitor')
  fireEvent.click(create)
  fireEvent.click(create)
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not load current data')
  expect(screen.getByRole('status')).toHaveTextContent('Monitor created.')
  expect(screen.getByLabelText('Name')).toHaveValue('')
  expect(create).toBeDisabled()
  fireEvent.click(screen.getByText('Refresh'))
  await waitFor(() => expect(create).toBeEnabled())
  expect(write).toHaveBeenCalledTimes(1)
  expect(monitors).toHaveBeenCalledTimes(3)
})

test.each([[true, false], [false, true]])('deletion requires confirmation (demo %s, seeded %s)', async (demo, seeded) => {
  const { write } = mockAdmin(seeded)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  render(<Admin token="example" demo={demo} />)
  const remove = await screen.findByText('Delete')
  fireEvent.click(remove)
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('Station'))
  expect(write).not.toHaveBeenCalled()
  fireEvent.click(remove)
  await screen.findByText('Monitor deleted.')
  expect(write).toHaveBeenCalledWith(expect.stringMatching(/\/monitors\/7$/), expect.objectContaining({ method: 'DELETE' }))
})
