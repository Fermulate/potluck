import { cn } from './cn'

export interface ProgressBarProps {
  /** 0 to 1; anything beyond is drawn as full. */
  value: number
  /** Accessible name, e.g. "Your progress". */
  label: string
  /** Read out instead of a percentage, e.g. "$120 of $250". */
  valueText?: string
  size?: 'sm' | 'md'
  tone?: 'saffron' | 'olive'
  className?: string
}

const tones = { saffron: 'bg-saffron', olive: 'bg-olive' } as const

/** A straight progress track. Moves smoothly unless the person prefers reduced motion. */
export function ProgressBar({
  value,
  label,
  valueText,
  size = 'md',
  tone = 'saffron',
  className,
}: ProgressBarProps) {
  const percent = Math.min(1, Math.max(0, value)) * 100
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.floor(percent)}
      aria-valuetext={valueText}
      className={cn(
        'w-full overflow-hidden rounded-pill bg-sunken ring-1 ring-line ring-inset',
        size === 'sm' ? 'h-2' : 'h-3.5',
        className,
      )}
    >
      <div
        className={cn(
          'h-full rounded-pill transition-[width] duration-500 ease-out motion-reduce:transition-none',
          tones[tone],
        )}
        style={{ width: `${percent}%` }}
      />
    </div>
  )
}
