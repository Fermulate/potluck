import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { ProgressBar } from './progress-bar'

describe('ProgressBar', () => {
  it('announces its name and a readable value', () => {
    render(<ProgressBar value={0.48} label="Your progress" valueText="$120 of $250" />)
    const bar = screen.getByRole('progressbar', { name: 'Your progress' })
    expect(bar).toHaveAttribute('aria-valuenow', '48')
    expect(bar).toHaveAttribute('aria-valuetext', '$120 of $250')
  })

  it.each([
    [1.4, '100'],
    [-1, '0'],
    [0.999, '99'],
  ])('draws %f as %s', (value, now) => {
    render(<ProgressBar value={value} label="Total" size="sm" tone="olive" />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', now)
  })
})
