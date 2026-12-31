import { useLayoutEffect, useRef, type RefObject } from "react";
import { motionDuration, motionEasing, wholePixelEasing } from "../styles/motion";
import type { NodeId } from "../stores/workspace";

/** More new commits than this do not glide: that is another history, not the next commit. */
const MOST = 3;

interface Rows {
  /** What the rows show. Nothing glides when it changes (search, map). */
  view: string;
  rowHeight: number;
  /** The newest commit that is shown. */
  first: NodeId | null;
  indexById: ReadonlyMap<NodeId, number>;
}

/**
 * A commit that lands on top pushes the others down. The layout is final in
 * the first frame and only the picture catches up, as one piece, so keys and
 * clicks are never held back. `commits` holds all rows below the first one.
 */
export function useLanding(commits: RefObject<HTMLElement | null>, { view, rowHeight, first, indexById }: Rows): void {
  const last = useRef<Rows | null>(null);
  useLayoutEffect(() => {
    const before: Rows | null = last.current;
    last.current = { view, rowHeight, first, indexById };
    const element: HTMLElement | null = commits.current;
    if (element === null || before === null || before.first === null || before.view !== view || before.rowHeight !== rowHeight) return;
    const landed: number = (indexById.get(before.first) ?? 0) - (before.indexById.get(before.first) ?? 0);
    // Further down nobody sees it, and the rows there stay where they are anyway.
    const inSight: boolean = (element.closest('[role="tree"]')?.scrollTop ?? 0) < rowHeight;
    const duration: number = landed > 0 && landed <= MOST && inSight ? motionDuration("base") : 0;
    if (duration === 0) return;
    const way: number = landed * rowHeight;
    element.animate({ transform: [`translateY(${-way}px)`, "translateY(0)"] }, { duration, easing: wholePixelEasing(duration)(way) });
    // Fade in only the newly landed commit rows at the top of the list.
    const fadeEasing: string = motionEasing();
    for (const child of element.children) {
      if (!(child instanceof HTMLElement) || typeof child.animate !== "function") continue;
      if (Number.parseFloat(child.style.top) < way) {
        child.animate({ opacity: [0, 1] }, { duration, easing: fadeEasing });
      }
    }
  }, [commits, view, rowHeight, first, indexById]);
}
