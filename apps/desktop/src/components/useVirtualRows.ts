import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Viewport height assumed before layout (and in environments without layout, such as tests). */
const FALLBACK_VIEWPORT = 800;

export interface VirtualWindow {
  /** First rendered row index (inclusive). */
  start: number;
  /** Last rendered row index (exclusive). */
  end: number;
  /**
   * Scrolls the minimum distance needed to show the rows from `index` to
   * `last`; when they do not fit, `index` comes to the top. `covered` is how
   * much of the top something else stands in front of.
   */
  ensureVisible: (index: number, last?: number, covered?: number) => void;
  /** Sets the container scroll offset and immediately syncs the rendered window. */
  scrollTo: (top: number) => void;
}

/** A row that is the same one as long as its key is. */
interface KeyedRow {
  key: string;
}

/** Top of every row, and as one more entry the height of all of them. */
export function offsetsOf(heights: readonly number[]): readonly number[] {
  const offsets: number[] = [0];
  let top = 0;
  for (const height of heights) offsets.push((top += height));
  return offsets;
}

/** The row at a distance from the top (the last one when it is further down). */
export function rowAtOffset(offsets: readonly number[], distance: number): number {
  let low = 0;
  let high: number = offsets.length - 2;
  while (low < high) {
    const middle: number = (low + high + 1) >> 1;
    if ((offsets[middle] as number) <= distance) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

/** Pure window computation, exported for tests. */
export function computeWindow(offsets: readonly number[], scrollTop: number, viewportHeight: number, overscan: number): { start: number; end: number } {
  const count: number = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const top: number = Math.max(0, scrollTop);
  const start: number = Math.max(0, rowAtOffset(offsets, top) - overscan);
  const end: number = Math.min(count, rowAtOffset(offsets, top + viewportHeight) + 1 + overscan);
  return { start, end };
}

/**
 * Where to scroll so that what is on screen stays there after rows above it
 * came, went or changed their height: the first row on screen that still
 * exists keeps its place. When none of them does, the nearest row above them
 * comes to the top. Exported for tests.
 */
export function keepPlace(
  before: { rows: readonly KeyedRow[]; offsets: readonly number[] },
  after: { rows: readonly KeyedRow[]; offsets: readonly number[] },
  scrollTop: number,
  viewportHeight: number,
): number {
  if (scrollTop <= 0 || before.rows.length === 0) return scrollTop;
  const places: Map<string, number> = new Map(after.rows.map((row, index) => [row.key, after.offsets[index] as number]));
  const first: number = rowAtOffset(before.offsets, scrollTop);
  for (let index = first; index < before.rows.length && (before.offsets[index] as number) < scrollTop + viewportHeight; index += 1) {
    const place: number | undefined = places.get((before.rows[index] as KeyedRow).key);
    if (place !== undefined) return Math.max(0, place + scrollTop - (before.offsets[index] as number));
  }
  for (let index = first - 1; index >= 0; index -= 1) {
    const place: number | undefined = places.get((before.rows[index] as KeyedRow).key);
    if (place !== undefined) return place;
  }
  return 0;
}

/**
 * Windowed rendering for lists whose row heights are known beforehand. Only
 * rows in (and near) the viewport are mounted, so lists of any length render
 * in constant time.
 */
export function useVirtualRows(container: RefObject<HTMLElement | null>, rows: readonly KeyedRow[], offsets: readonly number[], overscan: number = 8): VirtualWindow {
  const scrollTopRef = useRef<number>(0);
  const [viewportHeight, setViewportHeight] = useState<number>(FALLBACK_VIEWPORT);
  const [, setWindowTick] = useState<number>(0);
  // The scroll container can be unmounted and recreated while the hook stays
  // mounted (for example when the list is swapped for another view and back),
  // so track the element itself rather than the ref object.
  const [element, setElement] = useState<HTMLElement | null>(null);

  const { start, end } = computeWindow(offsets, scrollTopRef.current, viewportHeight, overscan);
  const latestRef = useRef({ offsets, viewportHeight, overscan, start, end });
  latestRef.current = { offsets, viewportHeight, overscan, start, end };

  const syncScrollRange = useCallback((nextTop: number): void => {
    scrollTopRef.current = nextTop;
    const cur = latestRef.current;
    const next = computeWindow(cur.offsets, nextTop, cur.viewportHeight, cur.overscan);
    if (next.start !== cur.start || next.end !== cur.end) {
      setWindowTick((tick) => tick + 1);
    }
  }, []);

  useLayoutEffect(() => {
    if (container.current !== element) setElement(container.current);
  });

  useLayoutEffect(() => {
    if (element === null) {
      return;
    }
    const measure = (): void => setViewportHeight(element.clientHeight > 0 ? element.clientHeight : FALLBACK_VIEWPORT);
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
  }, [element, syncScrollRange]);

  const drawn = useRef({ rows, offsets });
  useLayoutEffect(() => {
    const before = drawn.current;
    drawn.current = { rows, offsets };
    const target: HTMLElement | null = container.current;
    if (target === null || before.offsets === offsets) return;
    // Not the element's own scrollTop: a list that became shorter has been cut off already.
    const place: number = keepPlace(before, drawn.current, scrollTopRef.current, latestRef.current.viewportHeight);
    if (place !== scrollTopRef.current) {
      target.scrollTop = place;
    }
    // Always sync to target.scrollTop: when rows shrink at the bottom and the
    // browser clamps scrollTop, keepPlace may still match the previous ref.
    syncScrollRange(target.scrollTop);
  }, [container, rows, offsets, syncScrollRange]);

  const scrollTo = useCallback(
    (top: number): void => {
      const target: HTMLElement | null = container.current;
      if (target === null) return;
      target.scrollTop = Math.max(0, top);
      syncScrollRange(target.scrollTop);
    },
    [container, syncScrollRange],
  );

  const ensureVisible = useCallback(
    (index: number, last: number = index, covered: number = 0): void => {
      const target: HTMLElement | null = container.current;
      const tops: readonly number[] = latestRef.current.offsets;
      if (target === null || index < 0 || index >= tops.length - 1) {
        return;
      }
      const top: number = Math.max(0, (tops[index] as number) - covered);
      const bottom: number = tops[Math.min(last + 1, tops.length - 1)] as number;
      const height: number = target.clientHeight > 0 ? target.clientHeight : FALLBACK_VIEWPORT;
      if (top < target.scrollTop) {
        scrollTo(top);
      } else if (bottom > target.scrollTop + height) {
        scrollTo(Math.min(top, bottom - height));
      }
    },
    [container, scrollTo],
  );

  return { start, end, ensureVisible, scrollTo };
}
