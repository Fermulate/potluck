import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { Amount, formatMoney } from './amount'

describe('formatMoney', () => {
  it('formats cents in the currency with a true minus sign', () => {
    expect(formatMoney(123456, 'USD', { locale: 'en-US' })).toBe('$1,234.56')
    expect(formatMoney(-500, 'USD', { locale: 'en-US' })).toBe('−$5.00')
  })

  it('respects currencies without minor units', () => {
    expect(formatMoney(1500, 'JPY', { locale: 'en-US' })).toBe('¥1,500')
  })

  it('uses the ISO minor units the database stores, not the locale default', () => {
    // Intl shows forints and Iraqi dinars with fewer decimals than ISO 4217 defines.
    const plain = (text: string) => text.replace(/\s/g, ' ')
    expect(plain(formatMoney(150000, 'HUF', { locale: 'en-US' }))).toBe('HUF 1,500.00')
    expect(plain(formatMoney(1500, 'IQD', { locale: 'en-US' }))).toBe('IQD 1.500')
  })

  it('never shows a minus on zero', () => {
    expect(formatMoney(-0, 'USD', { locale: 'en-US' })).toBe('$0.00')
  })

  it('can always show the sign', () => {
    expect(formatMoney(2500, 'EUR', { locale: 'en-US', sign: 'always' })).toBe('+€25.00')
  })
})

describe('Amount', () => {
  it('announces the amount with its currency', () => {
    render(<Amount cents={4200} currency="USD" locale="en-US" />)
    expect(screen.getByText('$42.00')).toHaveClass('sr-only')
  })

  it('marks negative amounts as owed by you', () => {
    const { container } = render(<Amount cents={-1250} currency="USD" locale="en-US" />)
    const root = container.firstElementChild!
    expect(root).toHaveAttribute('data-tone', 'owe')
    expect(root).toHaveTextContent('−$12.50')
  })

  it('marks positive amounts as owed to you', () => {
    const { container } = render(<Amount cents={800} currency="USD" locale="en-US" />)
    expect(container.firstElementChild).toHaveAttribute('data-tone', 'owed')
  })

  it('shows a negated zero without a minus', () => {
    const { container } = render(<Amount cents={-0} currency="USD" locale="en-US" />)
    expect(container.firstElementChild).toHaveTextContent('$0.00')
    expect(container.firstElementChild).not.toHaveTextContent('−')
  })

  it('treats zero as neutral', () => {
    const { container } = render(<Amount cents={0} currency="USD" locale="en-US" />)
    expect(container.firstElementChild).toHaveAttribute('data-tone', 'neutral')
  })

  it('mutes a zero amount even when the caller names it owed or owing', () => {
    // Design rule (docs/design.md): settled or zero amounts are muted grey, on either surface.
    for (const tone of ['owe', 'owed'] as const) {
      const { container, unmount } = render(
        <Amount cents={0} currency="USD" locale="en-US" tone={tone} surface="hero" />,
      )
      expect(container.firstElementChild).toHaveAttribute('data-tone', 'settled')
      unmount()
    }
    const { container } = render(<Amount cents={500} currency="USD" locale="en-US" tone="owe" />)
    expect(container.firstElementChild).toHaveAttribute('data-tone', 'owe')
  })

  it('lets callers override the spoken label', () => {
    render(<Amount cents={800} currency="USD" locale="en-US" srLabel="You are owed $8.00" />)
    expect(screen.getByText('You are owed $8.00')).toBeInTheDocument()
  })

  it('announces the final value immediately even while counting up', () => {
    render(<Amount cents={99900} currency="USD" locale="en-US" countUp />)
    expect(screen.getByText('$999.00')).toHaveClass('sr-only')
  })

  describe('set to fit its container', () => {
    /** Largest font size allowed, in percent of the container's width. */
    function largestSize(cents: number, countUp = false) {
      const { container, unmount } = render(
        <Amount cents={cents} currency="USD" locale="en-US" fit countUp={countUp} />,
      )
      const line = container.querySelector<HTMLElement>('[style*="font-size"]')!
      const [, share] = /([\d.]+)cqi/.exec(line.style.fontSize)!
      unmount()
      return Number(share)
    }

    it('gets smaller as the amount gets longer, with every digit still there', () => {
      expect(largestSize(123456789)).toBeLessThan(largestSize(12345))
      const { container } = render(<Amount cents={123456789} currency="USD" locale="en-US" fit />)
      expect(container.querySelector('[aria-hidden]')).toHaveTextContent('$1,234,567.89')
    })

    it('holds its size while counting up', () => {
      expect(largestSize(123456789, true)).toBe(largestSize(123456789))
    })
  })
})
