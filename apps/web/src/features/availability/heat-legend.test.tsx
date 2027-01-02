import { t } from '@potluck/i18n'
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { HeatLegend } from './availability-heatmap'

describe('HeatLegend', () => {
  it('leaves out the busy swatch when there is no busy time on the grid', () => {
    render(<HeatLegend />)
    expect(screen.getByText(t('availability.heatLegendNobody'))).toBeInTheDocument()
    expect(screen.queryByText(t('availability.busy'))).not.toBeInTheDocument()
  })

  it('explains the hatching once busy time shows up', () => {
    render(<HeatLegend showBusy />)
    expect(screen.getByText(t('availability.busy'))).toBeInTheDocument()
  })

  it('explains the dot and the ring where the viewer has times of their own', () => {
    const { rerender } = render(<HeatLegend />)
    expect(screen.queryByText(t('availability.heatLegendMine.yes'))).not.toBeInTheDocument()
    rerender(<HeatLegend showMine />)
    expect(screen.getByText(t('availability.heatLegendMine.yes'))).toBeInTheDocument()
    expect(screen.getByText(t('availability.heatLegendMine.maybe'))).toBeInTheDocument()
  })

  it('links to the heatmap section of the guide', () => {
    render(<HeatLegend />)
    expect(
      screen.getByRole('link', { name: new RegExp(t('help.topics.heatmap')) }),
    ).toHaveAttribute('href', expect.stringContaining('/plans/availability/#the-live-heatmap'))
  })
})
