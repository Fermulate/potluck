import {
  Toaster as SonnerToaster,
  toast as sonner,
  type ToasterProps as SonnerToasterProps,
} from 'sonner'

/** An error this recent still belongs to what is happening now ("Saved, but the files..."). */
const FRESH_MS = 1000
const errorsShown = new Map<string | number, number>()

/**
 * Takes away error messages that no longer hold: the next thing went through, or the page they
 * were about is gone. An error shown in the same moment stays.
 */
export function dismissStaleErrors() {
  for (const [id, shownAt] of errorsShown) {
    if (Date.now() - shownAt < FRESH_MS) continue
    errorsShown.delete(id)
    sonner.dismiss(id)
  }
}

/** Sonner's `toast`, where a success clears the errors before it. */
export const toast: typeof sonner = Object.assign(
  ((...args: Parameters<typeof sonner>) => sonner(...args)) as typeof sonner,
  sonner,
  {
    error: (...args: Parameters<typeof sonner.error>) => {
      const id = sonner.error(...args)
      errorsShown.set(id, Date.now())
      return id
    },
    success: (...args: Parameters<typeof sonner.success>) => {
      dismissStaleErrors()
      return sonner.success(...args)
    },
  },
)

/**
 * One rule below `lg`: under the top bar, over the page's title. The back and close buttons are
 * above it, and what there is to do on a page comes further down or at the bottom edge. With a
 * sheet open, whose title and close button are about there, it goes above the sheet instead.
 */
const BELOW_TOP_BAR = {
  left: 12,
  right: 12,
  top: 'calc(var(--toast-top, 4rem) + env(safe-area-inset-top))',
}

export interface ToasterProps extends Omit<SonnerToasterProps, 'containerAriaLabel'> {
  /** Accessible name of the notifications region, e.g. "Notifications". */
  label: string
}

/**
 * Sonner, dressed in Potluck tokens. Mount once near the root. Pass the
 * resolved theme so the toasts match the app.
 */
export function Toaster({ label, theme = 'light', ...props }: ToasterProps) {
  return (
    <SonnerToaster
      containerAriaLabel={label}
      theme={theme}
      position="top-center"
      gap={8}
      offset={BELOW_TOP_BAR}
      mobileOffset={BELOW_TOP_BAR}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            'group flex w-full items-center gap-3 rounded-pill border border-line bg-ink py-2.5 pr-2.5 pl-4 text-paper shadow-pop font-sans text-[0.9375rem] font-medium',
          title: 'font-semibold leading-tight',
          description: 'text-sm text-paper/70',
          icon: 'shrink-0 [&_svg]:size-5',
          success: '[&_[data-icon]]:text-hero-olive',
          error: '[&_[data-icon]]:text-hero-tomato',
          warning: '[&_[data-icon]]:text-hero-saffron',
          info: '[&_[data-icon]]:text-hero-saffron',
          actionButton:
            'ml-auto shrink-0 rounded-pill bg-paper px-3 py-1.5 text-sm font-semibold text-ink',
          cancelButton: 'ml-auto shrink-0 rounded-pill px-3 py-1.5 text-sm text-paper/80',
          closeButton: 'text-paper/70',
        },
      }}
      {...props}
    />
  )
}
