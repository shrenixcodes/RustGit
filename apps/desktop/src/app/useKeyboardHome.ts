import { useEffect } from "react";
import { THREAD_ID } from "../thread/focusThread";

/** Marks an area that takes the keyboard when the thing in it that had it is gone. It has to be focusable. */
export const KEYBOARD_HOME = { "data-keyboard-home": "" } as const;

/** Taken away, or under something that lies over it. */
const isGone = (element: Element): boolean => !element.isConnected || element.closest("[inert]") !== null;

/** Finds a connected, non-inert fallback target when both the focused element and its home are gone. */
function fallbackTarget(): HTMLElement | null {
  const thread: HTMLElement | null = document.getElementById(THREAD_ID);
  if (thread !== null && !isGone(thread)) return thread;
  const visibleHome: HTMLElement | undefined = [...document.querySelectorAll<HTMLElement>("[data-keyboard-home]")].find((element) => !isGone(element));
  if (visibleHome !== undefined) return visibleHome;
  return document.querySelector<HTMLElement>("main button:not(:disabled), main [href], main input:not(:disabled), main [tabindex]:not([tabindex='-1'])");
}

/**
 * Buttons come and go with what is open, and rows with what is deleted. When
 * the one that had the keyboard disappears, the browser gives it to nobody and
 * every key after that is lost. So it goes to the area it was in, to the
 * thread, or to another visible keyboard home.
 */
export function useKeyboardHome(): void {
  useEffect(() => {
    let last: Element | null = null;
    let home: HTMLElement | null = null;
    const onFocusIn = (event: FocusEvent): void => {
      if (!(event.target instanceof Element)) return;
      last = event.target;
      // Do not keep a stale disconnected home from an earlier container (e.g. a closed Sheet).
      home = last.closest<HTMLElement>("[data-keyboard-home]");
    };
    const observer = new MutationObserver(() => {
      const active: Element | null = document.activeElement;
      if (last === null || !isGone(last) || (active !== null && active !== document.body && !isGone(active))) return;
      const target: HTMLElement | null = home !== null && !isGone(home) ? home : fallbackTarget();
      target?.focus({ preventScroll: true });
    });
    document.addEventListener("focusin", onFocusIn);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["inert"] });
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      observer.disconnect();
    };
  }, []);
}
