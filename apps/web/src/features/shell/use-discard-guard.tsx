import { t } from '@potluck/i18n'
import { ConfirmDialog, leaveBackEntries, useBackToClose } from '@potluck/ui'
import { useBlocker, useCanGoBack } from '@tanstack/react-router'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useGoBack } from '@/lib/back'

/**
 * Asks once before a form with something typed in it is left: by its close button (`close`), by
 * going back, or by a link elsewhere on the page. Call `release` when it saved.
 */
export function useDiscardGuard({
  dirty,
  title,
  onClose,
  inSheet = false,
}: {
  dirty: boolean
  title: string
  onClose: () => void
  /** The form is in a sheet, which already closes on back: pass `close` to its `onOpenChange`. */
  inSheet?: boolean
}): { close: () => void; release: () => void; dialog: ReactNode } {
  const canGoBack = useCanGoBack()
  const goBack = useGoBack()
  const [asking, setAsking] = useState(false)
  const answer = useRef<((leave: boolean) => void) | null>(null)
  const [released, setReleased] = useState(false)
  // The save that releases the form navigates right away, before the next render.
  const free = useRef(false)
  const guarded = dirty && !released
  // Nothing typed any more, like a sheet that closed: the next entry is asked about again.
  if (!dirty && released) setReleased(false)
  useEffect(() => {
    if (!dirty) free.current = false
  }, [dirty])
  const release = () => {
    free.current = true
    setReleased(true)
  }

  const ask = () =>
    new Promise<boolean>((resolve) => {
      answer.current?.(false)
      answer.current = resolve
      setAsking(true)
    })
  const settle = (leave: boolean) => {
    if (leave) release()
    setAsking(false)
    answer.current?.(leave)
    answer.current = null
  }
  const leaveBy = async (go: () => void) => {
    if (guarded && !free.current && !(await ask())) return
    go()
  }

  useBackToClose(guarded && !inSheet, () => void leaveBy(canGoBack ? goBack : onClose))
  useBlocker({
    shouldBlockFn: async ({ action }) => {
      if (action !== 'PUSH' || free.current) return false
      const leave = await ask()
      if (leave) await leaveBackEntries()
      return !leave
    },
    enableBeforeUnload: false,
    disabled: !guarded,
  })
  useEffect(() => () => answer.current?.(false), [])

  return {
    close: () => void leaveBy(onClose),
    release,
    dialog: (
      <ConfirmDialog
        open={asking}
        onOpenChange={(open) => {
          if (!open && asking) settle(false)
        }}
        title={title}
        description={t('common.discardBody')}
        confirmLabel={t('common.discard')}
        cancelLabel={t('common.keepEditing')}
        closeLabel={t('common.close')}
        tone="danger"
        onConfirm={() => settle(true)}
      />
    ),
  }
}
