import { useCallback, useEffect, useRef, type RefObject, type SyntheticEvent } from "react";

/**
 * Opens a <dialog> as a modal while the component is mounted and closes it on
 * unmount. Returns the handler to pass as the dialog's `onClose`.
 *
 * Closing in the effect's cleanup queues a `close` event. Under StrictMode,
 * effects run mount → cleanup → mount, so that event arrives after the dialog
 * has been opened again. The handler only calls `onClose` when the dialog is
 * actually closed, so the dialog stays open in development and a close the
 * writer causes (Escape, a close button) still reaches `onClose`.
 */
export function useModalDialog(
  ref: RefObject<HTMLDialogElement | null>,
  onClose: () => void,
): (event: SyntheticEvent<HTMLDialogElement>) => void {
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
    return () => dialog?.close();
  }, [ref]);

  return useCallback((event: SyntheticEvent<HTMLDialogElement>) => {
    if (!event.currentTarget.open) latest.current();
  }, []);
}
