/**
 * `useDiscardGuard` without a router: closing never asks. For form tests that are about the form.
 * The real one is tested in `features/shell/use-discard-guard.test.tsx`.
 */
export const useDiscardGuard = ({ onClose }: { onClose: () => void }) => ({
  close: onClose,
  release: () => {},
  dialog: null,
})
