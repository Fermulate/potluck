import { minorUnits } from '@potluck/core'
import { ChevronDown } from 'lucide-react'
import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
  type ChangeEvent,
  type Dispatch,
  type SetStateAction,
} from 'react'
import { cn } from './cn'
import {
  formatDecimalInput,
  parseDecimalInput,
  readDecimalInput,
  type DecimalProblem,
} from './decimal-input'
import { useField } from './field'

function currencySymbol(currency: string, locale?: string): string {
  return (
    new Intl.NumberFormat(locale, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0)
      .find((p) => p.type === 'currency')?.value ?? currency
  )
}

/**
 * Parses what someone typed into integer minor units (see `decimal-input.ts` for how commas and
 * points are read). Returns null for empty input and for text that is not clearly one amount.
 */
export function parseMoneyInput(text: string, currency: string, locale?: string): number | null {
  return parseDecimalInput(text, minorUnits(currency), locale)
}

/** Editable text for an amount in minor units, e.g. "12.50" or "12,50" in German. */
export function formatMoneyInput(cents: number | null, currency: string, locale?: string): string {
  return formatDecimalInput(cents, minorUnits(currency), locale)
}

export interface MoneyTextOptions {
  value: number | null
  /** `unread` is true when the text is not an amount (`cents` is null, but the field not empty). */
  onValueChange: (cents: number | null, unread: boolean) => void
  currency: string
  locale?: string
  /** Largest allowed value in minor units. */
  max?: number
}

/** Why a money field has no amount, or did not take an edit. */
export type MoneyProblem = DecimalProblem | 'tooBig'

/** Give it a state setter to count the money fields inside whose text is not an amount. */
export const UnreadCount = createContext<Dispatch<SetStateAction<number>> | null>(null)

/**
 * The text state behind a money field. The text stays as typed; parent updates are followed, and
 * it is redrawn when the currency or locale changes (the minor units stay put). Text that is not
 * an amount has no value: `problem` says why, at once when more typing cannot fix it, otherwise
 * when the field is left.
 */
export function useMoneyText({ value, onValueChange, currency, locale, max }: MoneyTextOptions) {
  const digits = minorUnits(currency)
  const [text, setText] = useState(() => formatMoneyInput(value, currency, locale))
  const [lastValue, setLastValue] = useState(value)
  const [refused, setRefused] = useState<MoneyProblem | null>(null)
  const [left, setLeft] = useState(false)
  const format = `${currency}|${locale ?? ''}`
  const [lastFormat, setLastFormat] = useState(format)
  const reading = readDecimalInput(text, digits, locale)
  const units = reading?.units ?? null

  if (format !== lastFormat) {
    setLastFormat(format)
    setLastValue(value)
    setRefused(null)
    // Text without a value stays: it may well be an amount in the new currency.
    if (value !== null || text === '') setText(formatMoneyInput(value, currency, locale))
  } else if (value !== lastValue) {
    // Sync when the parent changes the value (reset, quick amounts).
    setLastValue(value)
    if (value !== units) {
      setRefused(null)
      setText(formatMoneyInput(value, currency, locale))
    }
  }

  const report = useEffectEvent(() => {
    if (value === null && units !== null && (max === undefined || units <= max)) {
      onValueChange(units, false)
    }
  })
  useEffect(() => report(), [format])

  const onTextChange = (raw: string) => {
    const next = readDecimalInput(raw, digits, locale)
    setLeft(false)
    if (!next) return setRefused('unclear')
    if (next.units !== null && max !== undefined && next.units > max) return setRefused('tooBig')
    setRefused(null)
    setText(next.text)
    setLastValue(next.units)
    onValueChange(next.units, next.text !== '' && next.units === null)
  }

  /** Redraws the amount as it was understood, so "1,234" or "12,50" is never left to guess at. */
  const onTextBlur = () => {
    setLeft(true)
    if (units !== null) setText(formatMoneyInput(units, currency, locale))
  }

  const problem =
    refused ?? (reading?.problem && (left || !reading.waiting) ? reading.problem : null)
  /** Something is typed that is not an amount: a form must not save as if it were empty. */
  const unread = text !== '' && units === null
  const setCount = useContext(UnreadCount)
  useEffect(() => {
    if (!unread || !setCount) return
    setCount((n) => n + 1)
    return () => setCount((n) => n - 1)
  }, [unread, setCount])
  return { text, onTextChange, onTextBlur, problem, unread }
}

/**
 * Focuses the first field in `root` with text that is not an amount, and says whether there was
 * one. Call before saving a form, where such a field would count as empty.
 */
export function focusUnread(root: ParentNode | null): boolean {
  const field = root?.querySelector<HTMLInputElement>('input[data-unread]')
  field?.focus()
  field?.blur()
  field?.focus()
  return !!field
}

export interface MoneyInputProps {
  /** Integer minor units, or null when empty. */
  value: number | null
  onValueChange: (cents: number | null) => void
  currency: string
  locale?: string
  /** Accessible name when not inside a `Field`, e.g. "Amount". */
  label?: string
  /** Opens a currency picker. Without it the chip is static. */
  onCurrencyPress?: () => void
  /** Accessible name for the currency chip button, e.g. "Change currency, USD". */
  currencyButtonLabel?: string
  /** Largest allowed value in minor units. */
  max?: number
  /** One short line on why typed text is not an amount, shown where the `Field` shows errors. */
  problemText?: (problem: MoneyProblem, max: number) => string
  autoFocus?: boolean
  size?: 'md' | 'lg'
  className?: string
}

/** Big, tabular amount entry with a currency chip. */
export const MoneyInput = forwardRef<HTMLInputElement, MoneyInputProps>(function MoneyInput(
  {
    value,
    onValueChange,
    currency,
    locale,
    label,
    onCurrencyPress,
    currencyButtonLabel,
    max = 99_999_999_99,
    problemText,
    autoFocus,
    size = 'lg',
    className,
  },
  ref,
) {
  const field = useField()
  const { text, onTextChange, onTextBlur, problem, unread } = useMoneyText({
    value,
    onValueChange,
    currency,
    locale,
    max,
  })
  const line = problem && problemText ? problemText(problem, max) : null
  const setProblem = field?.setProblem
  useEffect(() => {
    setProblem?.(line)
    return () => setProblem?.(null)
  }, [line, setProblem])
  const onChange = (e: ChangeEvent<HTMLInputElement>) => onTextChange(e.target.value)

  const symbol = currencySymbol(currency, locale)
  const chip = (
    <>
      <span className="text-base leading-none font-bold">{symbol}</span>
      <span className="text-xs font-semibold tracking-wide opacity-75">{currency}</span>
      {onCurrencyPress && <ChevronDown aria-hidden className="size-3.5 opacity-60" />}
    </>
  )
  const chipClass =
    'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-pill bg-saffron px-3 text-on-saffron'

  return (
    <div className={cn('@container flex items-center justify-center gap-3', className)}>
      {onCurrencyPress ? (
        <button
          type="button"
          onClick={onCurrencyPress}
          aria-label={currencyButtonLabel}
          className={cn(chipClass, 'transition-transform active:scale-95')}
        >
          {chip}
        </button>
      ) : (
        <span className={chipClass} aria-hidden>
          {chip}
        </span>
      )}
      <span className="inline-flex border-b-2 border-dashed border-transparent pb-1 transition-colors focus-within:border-ink/70">
        <input
          ref={ref}
          id={field?.id}
          aria-label={field ? undefined : label}
          aria-describedby={field?.describedBy}
          aria-invalid={field?.invalid || undefined}
          inputMode="decimal"
          autoComplete="off"
          enterKeyHint="done"
          autoFocus={autoFocus}
          placeholder="0"
          value={text}
          onChange={onChange}
          onBlur={onTextBlur}
          data-unread={unread || undefined}
          style={{
            width: `${Math.max(1, text.length) + 0.2}ch`,
            // Shrink to fit the container, next to the chip, as the number gets longer. A digit is
            // 0.64 of the font size wide, and the field is as many digits wide as above.
            fontSize: `min(${size === 'lg' ? 5 : 2.25}rem, calc((100cqi - 7rem) / ${(
              (Math.max(3, text.length) + 0.2) *
              0.65
            ).toFixed(2)}))`,
          }}
          className={cn(
            'min-w-[1.2ch] bg-transparent p-0 text-center leading-none font-extrabold tracking-tight text-ink tabular caret-tomato outline-none placeholder:text-line-strong',
            'focus-visible:outline-none',
          )}
        />
      </span>
    </div>
  )
})
