import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { RailScene } from './RailScene.tsx'

afterEach(cleanup)

test('switching between day and night keeps the train paused and preserves keyboard focus', () => {
  const { container } = render(<RailScene />)
  const pause = screen.getByRole('button', { name: 'Pause train animation' })
  const light = screen.getByRole('button', { name: 'Show nighttime train' })
  expect(container.querySelector('#moonlight')).toBeNull()
  fireEvent.click(pause)
  light.focus()
  fireEvent.click(light)
  expect(container.querySelector('#moonlight')).toBeInTheDocument()
  expect(light.closest('.scene')).toHaveClass('night')
  expect(screen.getByRole('button', { name: 'Show daytime train' })).toHaveFocus()
  expect(pause.closest('.scene')).toHaveClass('paused')

  fireEvent.click(light)
  expect(container.querySelector('#moonlight')).toBeNull()
  expect(light.closest('.scene')).not.toHaveClass('night')
  expect(light).toHaveAccessibleName('Show nighttime train')
  expect(pause).toHaveAccessibleName('Play train animation')
})
