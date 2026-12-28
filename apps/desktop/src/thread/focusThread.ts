import { useWorkspace } from "../stores/workspace";

/** The scrolling list of the thread; see ThreadView. */
export const THREAD_ID = "rg-thread";

/** Gives the thread the keyboard. After a search, the first commit that was found is the one to go on from. */
export function focusThread(toFirst: boolean = false): void {
  const thread: HTMLElement | null = document.getElementById(THREAD_ID);
  if (thread === null) return;
  if (toFirst) {
    const { focus, setFocus } = useWorkspace.getState();
    const found: string[] = [...thread.querySelectorAll<HTMLElement>("[data-row]")].map((row) => row.dataset.row as string);
    if (found[0] !== undefined && (focus === null || !found.includes(focus))) setFocus(found[0]);
  }
  thread.focus({ preventScroll: true });
}
