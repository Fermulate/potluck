import { minorUnits } from '@potluck/core'
import { formatMoney, intlLocale, t } from '@potluck/i18n'
import { formatMoneyInput, type MoneyProblem } from '@potluck/ui'

/** One short line on why typed text is not an amount in `currency`. */
export function amountProblem(problem: MoneyProblem, currency: string, max = 0): string {
  const digits = minorUnits(currency)
  switch (problem) {
    case 'decimals':
      return digits === 0
        ? t('expenses.amount.noDecimals', { currency })
        : t('expenses.amount.tooManyDecimals', { digits })
    case 'tooBig':
      return t('expenses.amount.tooBig', { amount: formatMoney(max, currency) })
    case 'unclear': {
      // 1234.50 dollars, 1234 yen, 1234.500 dinars: no thousands mark, the language's own decimal.
      const example = 1234 * 10 ** digits + 5 * 10 ** Math.max(0, digits - 1) * Number(digits > 0)
      return t('expenses.amount.unclear', {
        example: formatMoneyInput(example, currency, intlLocale()),
      })
    }
  }
}
