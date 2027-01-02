import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { MoreOptions } from './more-options'

const options = (open: boolean) => (
  <MoreOptions label="More options" summary="No notes" open={open}>
    <label>
      Notes <input />
    </label>
  </MoreOptions>
)

describe('MoreOptions', () => {
  it('stays folded with a summary until opened', () => {
    render(options(false))
    expect(screen.getByText('No notes')).toBeVisible()
    expect(screen.getByLabelText('Notes')).not.toBeVisible()
    fireEvent.click(screen.getByText('More options'))
    expect(screen.getByLabelText('Notes')).toBeVisible()
  })

  it('opens by itself when something inside is set', () => {
    const { rerender } = render(options(false))
    rerender(options(true))
    expect(screen.getByLabelText('Notes')).toBeVisible()
    // Clearing the last of it does not fold it away under the person's hands.
    rerender(options(false))
    expect(screen.getByLabelText('Notes')).toBeVisible()
  })
})
