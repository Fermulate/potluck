import type { ReactNode } from 'react'
import { cn } from './cn'

/** About how wide the heavy sans sets a character, in ems. Errs wide, so nothing is ever cut. */
function emOf(char: string): number {
  if (/\d/.test(char)) return 0.59
  if (/[.,'’\s]/.test(char)) return 0.25
  return /\p{Ll}/u.test(char) ? 0.59 : 0.75
}

/** Estimated width in ems of text set in the heavy tabular sans. */
export function textWidth(text: string): number {
  return [...text].reduce((sum, char) => sum + emOf(char), 0)
}

/**
 * One line that gets smaller instead of being cut off when it does not fit: for big amounts,
 * where a missing digit reads as a different number. The font size set around it is the largest
 * it gets. Takes the full width of its container.
 */
export function FitLine({
  width,
  className,
  children,
}: {
  /** Width of the finished text in ems (`textWidth`), so it holds still while counting up. */
  width: number
  className?: string
  children: ReactNode
}) {
  return (
    <span className={cn('@container block w-full', className)}>
      <span
        className="inline-block align-baseline whitespace-nowrap"
        style={{ fontSize: `min(1em, calc(100cqi / ${Math.max(1, width).toFixed(2)}))` }}
      >
        {children}
      </span>
    </span>
  )
}
