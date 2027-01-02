import { ChevronDown } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { cn } from './cn'

export interface MoreOptionsProps {
  /** The row's name, "More options". */
  label: string
  /** What is set inside, in one line, so nothing is hidden without a word. */
  summary: ReactNode
  /** Start open, for when something inside is not the default. Turning true later opens it too. */
  open?: boolean
  className?: string
  children: ReactNode
}

/** The rarer settings of a form, folded away under a row that says what they are set to. */
export function MoreOptions({
  label,
  summary,
  open = false,
  className,
  children,
}: MoreOptionsProps) {
  const [shown, setShown] = useState(open)
  const [asked, setAsked] = useState(open)
  if (open !== asked) {
    setAsked(open)
    if (open) setShown(true)
  }
  return (
    <details
      open={shown}
      onToggle={(event) => setShown(event.currentTarget.open)}
      className={cn('group/more rounded-card border border-line bg-card', className)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-card px-4 py-3.5 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-semibold">{label}</span>
          <span className="text-sm wrap-anywhere text-mute">{summary}</span>
        </span>
        <ChevronDown
          aria-hidden
          className="size-5 shrink-0 text-mute transition-transform duration-200 group-open/more:rotate-180 motion-reduce:transition-none"
        />
      </summary>
      <div className="flex flex-col gap-5 border-t border-line px-4 pt-4 pb-5 sm:px-5">
        {children}
      </div>
    </details>
  )
}
