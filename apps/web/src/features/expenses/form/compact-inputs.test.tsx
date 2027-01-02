import { t } from '@potluck/i18n'
import { MoneyInput } from '@potluck/ui'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { CompactMoneyInput, PercentInput } from './compact-inputs'

function MoneyHarness({ locale, currency = 'EUR' }: { locale: string; currency?: string }) {
  const [compact, setCompact] = useState<number | null>(null)
  const [big, setBig] = useState<number | null>(null)
  const [code, setCode] = useState(currency)
  return (
    <>
      <CompactMoneyInput
        aria-label="Line"
        value={compact}
        onValueChange={setCompact}
        currency={code}
        locale={locale}
      />
      <MoneyInput
        label="Total"
        value={big}
        onValueChange={setBig}
        currency={code}
        locale={locale}
      />
      <output aria-label="line cents">{compact ?? 'empty'}</output>
      <output aria-label="total cents">{big ?? 'empty'}</output>
      <button type="button" onClick={() => setCode('JPY')}>
        Yen
      </button>
    </>
  )
}

function type(name: string, value: string) {
  fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })
}

function typeBoth(text: string) {
  type('Line', text)
  type('Total', text)
}

describe('CompactMoneyInput', () => {
  it('says under itself why an amount is not read', () => {
    render(<MoneyHarness locale="de-DE" currency="JPY" />)
    type('Line', '1500,5')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent('empty')
    expect(screen.getByRole('alert')).toHaveTextContent(
      t('expenses.amount.noDecimals', { currency: 'JPY' }),
    )
    type('Line', '1,500')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent(/^1500$/)
  })

  it('reads "12,50" as twelve fifty in German, like the main amount field', () => {
    render(<MoneyHarness locale="de-DE" />)
    typeBoth('12,50')
    expect(screen.getByRole('textbox', { name: 'Line' })).toHaveValue('12,50')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent('1250')
    expect(screen.getByRole('status', { name: 'total cents' })).toHaveTextContent('1250')
  })

  it('reads "12,50" as twelve fifty in US English too', () => {
    render(<MoneyHarness locale="en-US" currency="USD" />)
    typeBoth('12,50')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent(/^1250$/)
    expect(screen.getByRole('status', { name: 'total cents' })).toHaveTextContent(/^1250$/)
    // Leaving the field shows what it understood.
    fireEvent.blur(screen.getByRole('textbox', { name: 'Line' }))
    expect(screen.getByRole('textbox', { name: 'Line' })).toHaveValue('12.50')
  })

  it('reads a typed dot as the decimal point in both locales', () => {
    render(<MoneyHarness locale="de-DE" />)
    type('Line', '7.5')
    fireEvent.blur(screen.getByRole('textbox', { name: 'Line' }))
    expect(screen.getByRole('textbox', { name: 'Line' })).toHaveValue('7,50')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent('750')
  })

  it('redraws its text when the currency changes', () => {
    render(<MoneyHarness locale="en-US" currency="USD" />)
    const line = screen.getByRole('textbox', { name: 'Line' })
    type('Line', '10.50')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent('1050')
    fireEvent.click(screen.getByRole('button', { name: 'Yen' }))
    // Same minor units, now whole yen: the field must not keep showing "10.50".
    expect(line).toHaveValue('1050')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent('1050')
  })

  it('uses the currency precision from the shared table', () => {
    render(<MoneyHarness locale="en-US" currency="HUF" />)
    type('Line', '1500')
    expect(screen.getByRole('status', { name: 'line cents' })).toHaveTextContent('150000')
  })
})

function PercentHarness({ locale, start }: { locale: string; start: number }) {
  const [basisPoints, setBasisPoints] = useState(start)
  return (
    <>
      <PercentInput
        aria-label="Share"
        basisPoints={basisPoints}
        onValueChange={setBasisPoints}
        locale={locale}
      />
      <output aria-label="basis points">{basisPoints}</output>
      <button type="button" onClick={() => setBasisPoints(2500)}>
        Quarter
      </button>
    </>
  )
}

describe('PercentInput', () => {
  function renderPercent(locale: string, basisPoints = 5000) {
    render(<PercentHarness locale={locale} start={basisPoints} />)
    return {
      input: screen.getByRole('textbox', { name: 'Share' }),
      value: () => Number(screen.getByRole('status', { name: 'basis points' }).textContent),
    }
  }

  it('reads "12,50" as 12.5% in German', () => {
    const { input, value } = renderPercent('de-DE')
    fireEvent.change(input, { target: { value: '12,50' } })
    expect(value()).toBe(1250)
    expect(input).toHaveValue('12,50')
  })

  it('agrees with the money fields in US English', () => {
    const { input, value } = renderPercent('en-US')
    fireEvent.change(input, { target: { value: '12,5' } })
    expect(input).toHaveValue('12,5')
    expect(value()).toBe(1250)
  })

  it('does not take a third decimal, and says why', () => {
    const { input, value } = renderPercent('en-US')
    fireEvent.change(input, { target: { value: '33,33' } })
    fireEvent.change(input, { target: { value: '33,333' } })
    expect(input).toHaveValue('33,33')
    expect(value()).toBe(3333)
    expect(screen.getByRole('alert')).toHaveTextContent(
      t('expenses.amount.tooManyDecimals', { digits: 2 }),
    )
  })

  it('passes on every keystroke, without waiting for blur or Enter', () => {
    const { input, value } = renderPercent('en-US')
    fireEvent.change(input, { target: { value: '3' } })
    expect(value()).toBe(300)
    fireEvent.change(input, { target: { value: '30.' } })
    expect(value()).toBe(3000)
    // A trailing decimal mark stays while typing.
    expect(input).toHaveValue('30.')
    fireEvent.blur(input)
    expect(input).toHaveValue('30')
  })

  it('shows the value with the locale decimal mark', () => {
    expect(renderPercent('de-DE', 3333).input).toHaveValue('33,33')
  })

  it('reads an emptied field as 0%', () => {
    const { input, value } = renderPercent('en-US')
    fireEvent.change(input, { target: { value: '' } })
    expect(value()).toBe(0)
    expect(input).toHaveValue('')
  })

  it('shows a value set from elsewhere', () => {
    const { input } = renderPercent('en-US')
    fireEvent.change(input, { target: { value: '40' } })
    fireEvent.click(screen.getByRole('button', { name: 'Quarter' }))
    expect(input).toHaveValue('25')
  })
})
