import { useEffect, useRef, type RefObject } from "react";

/**
 * Manages a native `<dialog>` element's top-layer lifecycle: opens via
 * `showModal()` (falling back to the `open` attribute when unsupported, such as
 * jsdom), moves focus to `initialFocus`, closes synchronously on cleanup or when
 * `open` becomes false, and restores focus to the previously active element.
 */
export function useModalDialog(
  dialog: RefObject<HTMLDialogElement | null>,
  initialFocus?: RefObject<HTMLElement | null>,
  open: boolean = true,
): void {
  const initialFocusRef = useRef(initialFocus);
  initialFocusRef.current = initialFocus;

  useEffect(() => {
    if (!open) return;
    const previousFocus: HTMLElement | null =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element: HTMLDialogElement | null = dialog.current;
    if (element === null) return;

    if (typeof element.showModal === "function" && !element.open) {
      element.showModal();
    } else if (!element.open) {
      element.setAttribute("open", "");
    }
    initialFocusRef.current?.current?.focus();

    return () => {
      if (typeof element.close === "function" && element.open) {
        element.close();
      } else if (element.hasAttribute("open")) {
        element.removeAttribute("open");
      }
      if (previousFocus?.isConnected) {
        previousFocus.focus();
      }
    };
  }, [dialog, open]);
}
