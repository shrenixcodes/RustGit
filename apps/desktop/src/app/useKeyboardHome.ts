import { useEffect } from "react";
import { THREAD_ID } from "../thread/focusThread";

/** Marks an area that takes the keyboard when the thing in it that had it is gone. It has to be focusable. */
export const KEYBOARD_HOME = { "data-keyboard-home": "" } as const;

/** Taken away, or under something that lies over it. */
const isGone = (element: Element): boolean => !element.isConnected || element.closest("[inert]") !== null;

/**
 * Buttons come and go with what is open, and rows with what is deleted. When
 * the one that had the keyboard disappears, the browser gives it to nobody and
 * every key after that is lost. So it goes to the area it was in, or to the
 * thread.
 */
export function useKeyboardHome(): void {
  useEffect(() => {
    let last: Element | null = null;
    let home: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent): void => {
      last = event.target as Element;
      home = last.closest<HTMLElement>("[data-keyboard-home]") ?? home;
    };
    const observer = new MutationObserver(() => {
      const active: Element | null = document.activeElement;
      if (last === null || !isGone(last) || (active !== null && active !== document.body && !isGone(active))) return;
      (home?.isConnected === true ? home : document.getElementById(THREAD_ID))?.focus({ preventScroll: true });
    });
    document.addEventListener("focusin", onFocusIn);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["inert"] });
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      observer.disconnect();
    };
  }, []);
}
