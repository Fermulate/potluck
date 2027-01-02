import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast, Toaster } from './toast'

const shown = (text: string) => screen.findByText(text)

describe('toast', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    toast.dismiss()
  })

  it('takes an old error away once something succeeds', async () => {
    render(<Toaster label="Notifications" />)
    act(() => void toast.error('That did not work.'))
    await shown('That did not work.')
    const later = Date.now() + 5000
    vi.spyOn(Date, 'now').mockReturnValue(later)
    act(() => void toast.success('Saved.'))
    await shown('Saved.')
    await waitFor(() => expect(screen.queryByText('That did not work.')).not.toBeInTheDocument())
  })

  it('keeps an error from the same moment, like a file that did not attach', async () => {
    render(<Toaster label="Notifications" />)
    act(() => {
      toast.error('The file did not attach.')
      toast.success('Saved.')
    })
    await shown('Saved.')
    expect(screen.getByText('The file did not attach.')).toBeInTheDocument()
  })
})
