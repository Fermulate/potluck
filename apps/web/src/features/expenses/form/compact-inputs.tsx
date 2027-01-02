import { t } from '@potluck/i18n'
import { cn, parseDecimalInput, readDecimalInput, useMoneyText } from '@potluck/ui'
import { useEffect, useEffectEvent, useId, useState, type InputHTMLAttributes } from 'react'
import { amountProblem } from './amount-problem'
import { formatPercent } from './split-state'

const inputClass =
  'h-11 w-full rounded-input border border-line-strong bg-card px-3 text-right text-base font-semibold tabular text-ink ' +
  'placeholder:font-normal placeholder:text-mute/70 transition-colors hover:border-ink/35 focus:border-ink focus-visible:outline-none ' +
  'aria-invalid:border-tomato'

/** Why the number above is not read, in one line. */
function Problem({ id, children }: { id: string; children: string | null }) {
  return children ? (
    <span
      id={id}
      role="alert"
      className="mt-1 block text-left text-xs leading-snug font-medium text-tomato-ink"
    >
      {children}
    </span>
  ) : null
}

type FieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  /** The field's place and width; the line under it takes the same. */
  className?: string
  inputClassName?: string
}

/**
 * A small right-aligned money field for split rows and line items. Reads and writes text in
 * `locale`, the same as the main amount field, and redraws when the currency changes. Says under
 * itself why typed text is not an amount, or through `onProblem` where there is no room.
 */
export function CompactMoneyInput({
  value,
  onValueChange,
  currency,
  locale,
  className,
  inputClassName,
  onBlur,
  onProblem,
  'aria-invalid': invalid,
  'aria-describedby': describedBy,
  ...props
}: {
  value: number | null
  onValueChange: (cents: number | null, unread: boolean) => void
  currency: string
  locale: string
  onProblem?: (problem: string | null) => void
} & FieldProps) {
  const problemId = useId()
  const { text, onTextChange, onTextBlur, problem, unread } = useMoneyText({
    value,
    onValueChange,
    currency,
    locale,
  })
  const line = problem && amountProblem(problem, currency)
  const report = useEffectEvent((next: string | null) => onProblem?.(next))
  useEffect(() => report(line), [line])
  const shown = onProblem ? null : line
  return (
    <span className={cn('block', className)}>
      <input
        inputMode="decimal"
        autoComplete="off"
        placeholder="0"
        value={text}
        onChange={(e) => onTextChange(e.target.value)}
        onBlur={(e) => {
          onTextBlur()
          onBlur?.(e)
        }}
        aria-invalid={line ? true : invalid}
        aria-describedby={shown ? problemId : describedBy}
        data-unread={unread || undefined}
        className={cn(inputClass, inputClassName)}
        {...props}
      />
      <Problem id={problemId}>{shown}</Problem>
    </span>
  )
}

/** A percent is never in the thousands, so "33,33" is thirty three point three three everywhere. */
const PERCENT = { grouping: false }

/**
 * Percent typed with up to two decimals. Every keystroke is passed on as it reads, so the value
 * is always what is on screen, however fast the fields are filled; nothing else rebalances. An
 * edit that is not a percent is not taken, and a line under the field says why.
 */
export function PercentInput({
  basisPoints,
  onValueChange,
  locale,
  className,
  inputClassName,
  ...props
}: {
  basisPoints: number
  onValueChange: (basisPoints: number) => void
  locale: string
} & FieldProps) {
  const problemId = useId()
  // Percent is two decimals, so the parsed units are basis points. Empty means 0%.
  const parse = (text: string) => parseDecimalInput(text, 2, locale, PERCENT) ?? 0
  const [text, setText] = useState<string | null>(null)
  const [refused, setRefused] = useState<string | null>(null)
  // The text as typed ("50.", "" or "07") while it still means the value; a value set from
  // elsewhere (the slider, even it out) shows formatted instead.
  const shown =
    text !== null && parse(text) === basisPoints ? text : formatPercent(basisPoints, locale)
  return (
    <span className={cn('block', className)}>
      <span className="relative block">
        <input
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          value={shown}
          onChange={(e) => {
            const next = readDecimalInput(e.target.value, 2, locale, PERCENT)
            if (!next || (next.problem && !next.waiting)) {
              setRefused(
                next?.problem === 'decimals'
                  ? t('expenses.amount.tooManyDecimals', { digits: 2 })
                  : t('expenses.amount.unclear', { example: formatPercent(3350, locale) }),
              )
              return
            }
            setRefused(null)
            setText(next.text)
            onValueChange(next.units ?? 0)
          }}
          onBlur={() => {
            setText(null)
            setRefused(null)
          }}
          aria-describedby={refused ? problemId : undefined}
          className={cn(inputClass, 'pr-7', inputClassName)}
          {...props}
        />
        <span
          aria-hidden
          className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-sm text-mute"
        >
          %
        </span>
      </span>
      <Problem id={problemId}>{refused}</Problem>
    </span>
  )
}

/**
 * A +/- amount for adjustment splits. Phone keypads often have no minus key, so the sign is a
 * toggle next to the field and the field holds the size of the adjustment.
 */
export function SignedMoneyInput({
  value,
  onValueChange,
  currency,
  locale,
  minusLabel,
  className,
  ...props
}: {
  value: number | null
  onValueChange: (cents: number | null) => void
  currency: string
  locale: string
  /** Accessible name of the sign toggle, pressed while the amount is taken off. */
  minusLabel: string
} & FieldProps) {
  const [negative, setNegative] = useState((value ?? 0) < 0)
  const isNegative = value !== null && value !== 0 ? value < 0 : negative
  const magnitude = value === null ? null : Math.abs(value)
  const signed = (cents: number | null, minus: boolean) =>
    cents === null ? null : minus ? -cents : cents
  return (
    <span className={cn('flex items-start gap-1', className)}>
      <button
        type="button"
        aria-pressed={isNegative}
        aria-label={minusLabel}
        onClick={() => {
          setNegative(!isNegative)
          onValueChange(signed(magnitude, !isNegative))
        }}
        className={cn(
          'grid h-11 w-9 shrink-0 place-items-center rounded-input border text-lg leading-none font-bold transition-colors',
          isNegative
            ? 'border-tomato/40 bg-tomato-soft text-tomato-ink'
            : 'border-olive/40 bg-olive-soft text-olive-ink',
        )}
      >
        <span aria-hidden>{isNegative ? '−' : '+'}</span>
      </button>
      <CompactMoneyInput
        currency={currency}
        locale={locale}
        value={magnitude}
        onValueChange={(cents) => onValueChange(signed(cents, isNegative))}
        className="min-w-0 flex-1"
        {...props}
      />
    </span>
  )
}
