import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { Field } from './field'
import {
  focusUnread,
  formatMoneyInput,
  MoneyInput,
  parseMoneyInput,
  UnreadCount,
} from './money-input'

describe('parseMoneyInput', () => {
  it('turns typed text into cents', () => {
    expect(parseMoneyInput('12.5', 'USD', 'en-US')).toBe(1250)
    expect(parseMoneyInput('0.07', 'USD', 'en-US')).toBe(7)
    expect(parseMoneyInput('1,234.56', 'USD', 'en-US')).toBe(123456)
    expect(parseMoneyInput('', 'USD', 'en-US')).toBeNull()
  })

  it('understands a comma decimal separator', () => {
    expect(parseMoneyInput('12,5', 'EUR', 'de-DE')).toBe(1250)
    expect(parseMoneyInput('12.5', 'EUR', 'de-DE')).toBe(1250)
  })

  it('drops dot grouping in comma decimal locales', () => {
    expect(parseMoneyInput('1.234,56', 'EUR', 'de-DE')).toBe(123456)
  })

  it('handles currencies without cents', () => {
    expect(parseMoneyInput('1500', 'JPY', 'ja-JP')).toBe(1500)
  })

  it('scales by the ISO minor units, so forints keep two decimals', () => {
    expect(parseMoneyInput('1500', 'HUF', 'en-US')).toBe(150000)
    expect(parseMoneyInput('2.5', 'IQD', 'en-US')).toBe(2500)
  })
})

describe('formatMoneyInput', () => {
  it('writes minor units back as editable text in the locale', () => {
    expect(formatMoneyInput(1250, 'USD', 'en-US')).toBe('12.50')
    expect(formatMoneyInput(1250, 'EUR', 'de-DE')).toBe('12,50')
    expect(formatMoneyInput(2000, 'USD', 'en-US')).toBe('20')
    expect(formatMoneyInput(1500, 'JPY', 'en-US')).toBe('1500')
    expect(formatMoneyInput(null, 'USD', 'en-US')).toBe('')
  })
})

function Harness({
  initial = null,
  locale = 'en-US',
}: {
  initial?: number | null
  locale?: string
}) {
  const [cents, setCents] = useState<number | null>(initial)
  const [currency, setCurrency] = useState(locale === 'de-DE' ? 'EUR' : 'USD')
  return (
    <>
      <Field label="Amount">
        <MoneyInput
          value={cents}
          onValueChange={setCents}
          currency={currency}
          locale={locale}
          problemText={(problem) => problem}
        />
      </Field>
      <output>{cents === null ? 'empty' : cents}</output>
      <button type="button" onClick={() => setCents(2000)}>
        Twenty
      </button>
      <button type="button" onClick={() => setCurrency('JPY')}>
        Yen
      </button>
    </>
  )
}

describe('MoneyInput', () => {
  it('reports cents as you type, and none for too many decimals', async () => {
    render(<Harness />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.type(input, '42.50')
    expect(screen.getByRole('status')).toHaveTextContent('4250')
    await userEvent.type(input, '9')
    expect(screen.getByRole('status')).toHaveTextContent('empty')
  })

  it('ignores letters', async () => {
    render(<Harness />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.type(input, '1a2.3b4')
    expect(input).toHaveValue('12.34')
  })

  it('shows the amount as it was read when the field is left', async () => {
    render(<Harness />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.type(input, '12,50')
    expect(input).toHaveValue('12,50')
    await userEvent.tab()
    expect(input).toHaveValue('12.50')
    expect(screen.getByRole('status')).toHaveTextContent(/^1250$/)
  })

  it('has no amount for text that could be two, keeps it, and says why', async () => {
    render(<Harness initial={500} />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.tripleClick(input)
    await userEvent.paste('1.234')
    expect(screen.getByRole('alert')).toHaveTextContent('unclear')
    expect(input).toBeInvalid()
    expect(screen.getByRole('status')).toHaveTextContent('empty')
    await userEvent.tab()
    expect(input).toHaveValue('1.234')
    await userEvent.type(input, ',50')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^123450$/)
  })

  it('leaves the field alone when something pasted is not a number, and says why', async () => {
    render(<Harness initial={500} />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.tripleClick(input)
    await userEvent.paste('12-15')
    expect(input).toHaveValue('5')
    expect(screen.getByRole('status')).toHaveTextContent(/^500$/)
    expect(screen.getByRole('alert')).toHaveTextContent('unclear')
  })

  it('waits until the field is left before calling half a thousand wrong', async () => {
    render(<Harness initial={null} />)
    await userEvent.click(screen.getByRole('button', { name: 'Yen' }))
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.type(input, '1,50')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.tab()
    expect(screen.getByRole('alert')).toHaveTextContent('decimals')
    expect(input).toHaveValue('1,50')
    await userEvent.type(input, '0')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent(/^1500$/)
  })

  it('reads kept text again when the currency changes', async () => {
    render(<Harness />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.type(input, '1.500')
    expect(screen.getByRole('status')).toHaveTextContent('empty')
    await userEvent.click(screen.getByRole('button', { name: 'Yen' }))
    expect(screen.getByRole('status')).toHaveTextContent(/^1500$/)
  })

  it('follows values set by the parent', async () => {
    render(<Harness initial={150} />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    expect(input).toHaveValue('1.50')
    await userEvent.click(screen.getByRole('button', { name: 'Twenty' }))
    expect(input).toHaveValue('20')
  })

  it('reads a pasted German amount with grouping', async () => {
    render(<Harness locale="de-DE" />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    await userEvent.click(input)
    await userEvent.paste('1.234,56')
    await userEvent.tab()
    expect(input).toHaveValue('1234,56')
    expect(screen.getByRole('status')).toHaveTextContent(/^123456$/)
  })

  it('reformats the text when the currency changes', async () => {
    render(<Harness initial={4250} />)
    const input = screen.getByRole('textbox', { name: 'Amount' })
    expect(input).toHaveValue('42.50')
    await userEvent.click(screen.getByRole('button', { name: 'Yen' }))
    expect(input).toHaveValue('4250')
    await userEvent.type(input, '{Backspace}')
    expect(input).toHaveValue('425')
    expect(screen.getByRole('status')).toHaveTextContent(/^425$/)
  })
})

describe('focusUnread', () => {
  it('goes to the field whose text is not an amount, and shows why', async () => {
    const { container } = render(
      <>
        <Harness initial={500} />
        <Harness />
      </>,
    )
    await userEvent.click(screen.getAllByRole('button', { name: 'Yen' })[1]!)
    const input = screen.getAllByRole('textbox', { name: 'Amount' })[1]!
    await userEvent.type(input, '1,50')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    let found = false
    act(() => {
      found = focusUnread(container)
    })
    expect(found).toBe(true)
    expect(input).toHaveFocus()
    expect(screen.getByRole('alert')).toHaveTextContent('decimals')
  })

  it('lets a form save when every field is an amount or empty', () => {
    const { container } = render(
      <>
        <Harness initial={500} />
        <Harness />
      </>,
    )
    expect(focusUnread(container)).toBe(false)
    expect(document.body).toHaveFocus()
  })
})

describe('UnreadCount', () => {
  function Form() {
    const [unread, setUnread] = useState(0)
    const [second, setSecond] = useState(true)
    return (
      <>
        <UnreadCount value={setUnread}>
          <Harness />
          {second && <Harness />}
        </UnreadCount>
        <p>{unread} unread</p>
        <button type="button" onClick={() => setSecond(false)}>
          Remove
        </button>
      </>
    )
  }

  it('counts the fields holding text that is not an amount, until read, emptied or gone', async () => {
    render(<Form />)
    const [first, second] = screen.getAllByRole('textbox', { name: 'Amount' })
    expect(screen.getByText('0 unread')).toBeInTheDocument()
    await userEvent.type(first!, '1.234')
    await userEvent.type(second!, '1.234')
    expect(screen.getByText('2 unread')).toBeInTheDocument()
    await userEvent.type(first!, ',50')
    expect(screen.getByText('1 unread')).toBeInTheDocument()
    await userEvent.clear(first!)
    expect(screen.getByText('1 unread')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove' }))
    expect(screen.getByText('0 unread')).toBeInTheDocument()
  })
})
