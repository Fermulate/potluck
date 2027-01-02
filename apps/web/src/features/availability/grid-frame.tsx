import { t } from '@potluck/i18n'
import { cn } from '@potluck/ui'
import { forwardRef, useState, type HTMLAttributes, type ReactNode } from 'react'
import { FADE_RIGHT, useMoreToTheRight } from '@/lib/overflow'
import type { GridModel } from './grid'
import { rememberSwipe, swipeKnown } from './swipe-hint'
import { axisLabels, dayNum, fullDay, month, shiftName, shiftShort, weekday } from './grid-labels'

export interface GridFrameProps extends HTMLAttributes<HTMLDivElement> {
  model: GridModel
  label: string
  renderCell: (slot: string, row: number, col: number) => ReactNode
}

// The time column stays put while the days scroll under it, so it has to cover everything beside
// and between its cells too: the scroller's own padding on the left and the gap below each row.
const TIME_COLUMN =
  'sticky left-0 z-10 bg-card shadow-[-1rem_0_0_var(--pl-card),0_3px_0_var(--pl-card),-1rem_3px_0_var(--pl-card)]'

/**
 * The days-by-times scaffold shared by the painter and the heatmap: column headers, hour
 * labels, and a cell renderer. ARIA grid semantics; the caller owns interaction. Days that do
 * not fit scroll sideways: a mouse gets a scrollbar, a finger a hint until its first swipe (the
 * painter's cells take the finger for painting, so only the dates can be swiped there).
 */
export const GridFrame = forwardRef<HTMLDivElement, GridFrameProps>(function GridFrame(
  { model, label, renderCell, className, ...props },
  ref,
) {
  const axis = axisLabels(model)
  const [scroller, more] = useMoreToTheRight<HTMLDivElement>()
  const [hint] = useState(() => !swipeKnown())
  const [swiped, setSwiped] = useState(false)
  // Labels like "10:30 AM" need more room than a bare hour.
  const wideAxis = axis.some((a, r) => a.visible && model.rows[r]!.minute % 60 !== 0)
  const shifted = model.days.some((day) => day.shift !== 0)
  const columns = `${wideAxis ? '3.75rem' : '2.75rem'} repeat(${model.days.length}, minmax(2.25rem, 1fr))`
  return (
    <>
      {hint && (more || swiped) && (
        // Gone for good after the first swipe, but its line stays until the next visit: the
        // grid must not jump under the finger.
        <p
          aria-hidden
          className={cn('hidden text-sm text-mute pointer-coarse:block', swiped && 'invisible')}
        >
          {t('availability.swipeHint')}
        </p>
      )}
      <div
        ref={scroller}
        className={cn(
          'relative -mx-4 overflow-x-auto px-4 pb-1 pointer-coarse:scrollbar-none pointer-fine:scrollbar-slim',
          more && FADE_RIGHT,
        )}
        onScroll={() => {
          if (!hint || swiped) return
          setSwiped(true)
          rememberSwipe()
        }}
      >
        <div
          ref={ref}
          role="grid"
          aria-label={label}
          aria-rowcount={model.rows.length + 1}
          aria-colcount={model.days.length + 1}
          className={cn('grid min-w-fit gap-x-[3px] gap-y-[3px] select-none', className)}
          style={{ gridTemplateColumns: columns }}
          {...props}
        >
          <div role="row" className="contents">
            <span role="columnheader" className={TIME_COLUMN}>
              <span className="sr-only">{t('availability.timeColumn')}</span>
            </span>
            {model.days.map((day, i) => {
              const m = month.format(day.date)
              const prev = model.days[i - 1]
              const showMonth = !prev || month.format(prev.date) !== m
              const shift = shiftName(day.shift)
              return (
                <span
                  role="columnheader"
                  key={day.key}
                  className="flex flex-col items-center pb-1.5 text-center leading-tight"
                >
                  {/* The header's text for assistive tech; the stacked labels below are visual. */}
                  <span className="sr-only">
                    {shift ? `${fullDay.format(day.date)}, ${shift}` : fullDay.format(day.date)}
                  </span>
                  <span aria-hidden className="text-[0.6875rem] font-semibold text-mute">
                    {weekday.format(day.date)}
                  </span>
                  <span aria-hidden className="tabular text-base font-extrabold">
                    {dayNum.format(day.date)}
                  </span>
                  <span
                    aria-hidden
                    className={cn(
                      'text-[0.625rem] font-semibold text-mute',
                      !showMonth && 'invisible',
                    )}
                  >
                    {m}
                  </span>
                  {shifted && (
                    <span aria-hidden className="text-[0.625rem] font-bold text-mute">
                      {shiftShort(day.shift) ?? '\u00a0'}
                    </span>
                  )}
                </span>
              )
            })}
          </div>
          {model.rows.map((_, r) => {
            const { time, visible } = axis[r]!
            return (
              <div role="row" key={r} className="contents">
                <span
                  role="rowheader"
                  className={cn(
                    TIME_COLUMN,
                    'pr-1.5 text-right tabular text-[0.6875rem] leading-none font-medium whitespace-nowrap text-mute',
                  )}
                  style={{ height: '1.5rem' }}
                >
                  <span className="sr-only">{time}</span>
                  {/* Sits on the line above its row, where that time starts. */}
                  {visible && (
                    <span aria-hidden className="relative -top-[0.45rem]">
                      {visible}
                    </span>
                  )}
                </span>
                {model.days.map((day, c) => {
                  const slot = model.cells[r]![c]
                  return slot ? (
                    <div key={day.key} className="contents">
                      {renderCell(slot, r, c)}
                    </div>
                  ) : (
                    <span
                      key={day.key}
                      role="gridcell"
                      aria-disabled
                      className="rounded-[0.3125rem] bg-sunken/40"
                      style={{ height: '1.5rem' }}
                    />
                  )
                })}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
})
