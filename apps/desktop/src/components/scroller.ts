/** Marks the part of a page that scrolls, so that keys pressed elsewhere can move it. */
export const PAGE_SCROLLER = { "data-scroller": "" } as const;

/** The part of a page that scrolls around an element, or inside of it. */
export const scrollerAround = (element: Element | null | undefined): HTMLElement | null => element?.closest<HTMLElement>("[data-scroller]") ?? null;
export const scrollerIn = (element: Element | null | undefined): HTMLElement | null => element?.querySelector<HTMLElement>("[data-scroller]") ?? null;

/** Lines of the last screen that stay in sight when a page is turned. */
const OVERLAP = 72;

/** Turns the page like Page Up and Page Down do, or goes to its beginning or end. */
export function turnPage(scroller: HTMLElement | null, key: string, back: boolean): boolean {
  if (scroller === null) return false;
  const step: number = Math.max(OVERLAP, scroller.clientHeight - OVERLAP);
  switch (key) {
    case "PageDown":
      scroller.scrollTop += step;
      return true;
    case "PageUp":
      scroller.scrollTop -= step;
      return true;
    case " ":
      scroller.scrollTop += back ? -step : step;
      return true;
    case "Home":
      scroller.scrollTop = 0;
      return true;
    case "End":
      scroller.scrollTop = scroller.scrollHeight;
      return true;
    default:
      return false;
  }
}
