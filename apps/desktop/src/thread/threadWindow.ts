import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Top of row `index`. The first row, where the next commit is written, is `lead` taller than the rest. */
export function rowTop(index: number, rowHeight: number, lead: number = 0): number {
  return index * rowHeight + (index > 0 ? lead : 0);
}

/** Rows to render for a scroll position, with overscan. */
export function computeThreadWindow(count: number, rowHeight: number, scrollTop: number, viewport: number, overscan: number, lead: number = 0): { start: number; end: number } {
  if (count === 0) return { start: 0, end: 0 };
  const rowAt = (position: number): number => (position < rowHeight + lead ? 0 : Math.floor((position - lead) / rowHeight));
  const first: number = rowAt(Math.max(0, scrollTop));
  const last: number = rowAt(Math.max(0, scrollTop) + viewport);
  const start: number = Math.max(0, Math.min(count - 1, first - overscan));
  const end: number = Math.min(count, last + 1 + overscan);
  return { start, end: Math.max(end, start + 1) };
}

export const OVERSCAN = 10;

/**
 * Windowed rendering for the history: rows of one height, the first one
 * taller. Only nearby rows are mounted, and scroll events that keep the same
 * visible range skip React renders.
 */
export function useThreadWindow(
  container: RefObject<HTMLElement | null>,
  count: number,
  rowHeight: number,
  lead: number,
): {
  start: number;
  end: number;
  totalHeight: number;
  viewport: number;
  ensureVisible: (index: number) => void;
  scrollBy: (distance: number) => void;
} {
  const scrollTopRef = useRef<number>(0);
  const [viewport, setViewport] = useState<number>(800);
  const [, setWindowTick] = useState<number>(0);

  const { start, end } = computeThreadWindow(count, rowHeight, scrollTopRef.current, viewport, OVERSCAN, lead);

  const latestRef = useRef({ count, rowHeight, lead, viewport, start, end });
  latestRef.current = { count, rowHeight, lead, viewport, start, end };

  const syncScrollRange = useCallback((nextTop: number): void => {
    scrollTopRef.current = nextTop;
    const cur = latestRef.current;
    const next = computeThreadWindow(cur.count, cur.rowHeight, nextTop, cur.viewport, OVERSCAN, cur.lead);
    if (next.start !== cur.start || next.end !== cur.end) setWindowTick((tick) => tick + 1);
  }, []);

  useLayoutEffect(() => {
    const element: HTMLElement | null = container.current;
    if (element === null) return;
    const measure = (): void => setViewport(element.clientHeight > 0 ? element.clientHeight : 800);
    const onScroll = (): void => syncScrollRange(element.scrollTop);
    measure();
    syncScrollRange(element.scrollTop);
    element.addEventListener("scroll", onScroll, { passive: true });
    const observer: ResizeObserver | null = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer?.disconnect();
    };
  }, [container, syncScrollRange]);

  const ensureVisible = useCallback(
    (index: number): void => {
      const element: HTMLElement | null = container.current;
      if (element === null) return;
      const cur = latestRef.current;
      const top: number = rowTop(index, cur.rowHeight, cur.lead);
      const bottom: number = top + cur.rowHeight + (index === 0 ? cur.lead : 0);
      const height: number = element.clientHeight > 0 ? element.clientHeight : 800;
      if (top < element.scrollTop) element.scrollTop = top;
      else if (bottom > element.scrollTop + height) element.scrollTop = bottom - height;
      else return;
      syncScrollRange(element.scrollTop);
    },
    [container, syncScrollRange],
  );

  const scrollBy = useCallback(
    (distance: number): void => {
      const element: HTMLElement | null = container.current;
      if (element === null || distance === 0) return;
      element.scrollTop += distance;
      syncScrollRange(element.scrollTop);
    },
    [container, syncScrollRange],
  );

  return { start, end, totalHeight: rowTop(count, rowHeight, lead), viewport, ensureVisible, scrollBy };
}
