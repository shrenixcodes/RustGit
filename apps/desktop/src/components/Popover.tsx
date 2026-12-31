import { useLayoutEffect, useRef, type ReactNode, type RefObject } from "react";

export interface Point {
  x: number;
  y: number;
}
/** What a panel belongs to: the thing that opened it, or the place of a click. */
export type Anchor = RefObject<HTMLElement | null> | Point;

/** Above dialogs and never cut off by what it stands in. Older system webviews fall back to a fixed place. */
const TOP_LAYER: boolean = typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;
/** Room between the panel and its anchor, and between the panel and the window. */
const GAP = 6;
const EDGE = 8;

function rectOf(anchor: Anchor): DOMRect | null {
  if ("x" in anchor) return new DOMRect(anchor.x, anchor.y, 0, 0);
  return anchor.current?.getBoundingClientRect() ?? null;
}

interface PopoverProps {
  anchor: Anchor;
  /** Which edges of panel and anchor stand under each other. */
  align?: "start" | "end";
  /** A click somewhere else. */
  onClose: () => void;
  /** False when a part of the content scrolls by itself; the panel is a column then. */
  scrolls?: boolean;
  className?: string;
  children: ReactNode;
}

/** A panel beside the thing that opened it: below when there is room, otherwise above. */
export function Popover({ anchor, align = "start", onClose, scrolls = true, className = "", children }: PopoverProps) {
  const panel = useRef<HTMLDivElement>(null);
  const latest = useRef({ anchor, onClose });
  useLayoutEffect(() => {
    latest.current = { anchor, onClose };
  });

  useLayoutEffect(() => {
    const element: HTMLDivElement | null = panel.current;
    if (element === null) return;
    if (TOP_LAYER && !element.matches(":popover-open")) element.showPopover();
    const place = (): void => {
      const from: DOMRect | null = rectOf(latest.current.anchor);
      if (from === null) return;
      element.style.maxHeight = "none";
      const { offsetWidth: width, offsetHeight: height } = element;
      const below: number = window.innerHeight - from.bottom - GAP - EDGE;
      const above: number = from.top - GAP - EDGE;
      const up: boolean = height > below && above > below;
      const available: number = Math.max(0, up ? above : below);
      const left: number = align === "end" ? from.right - width : from.left;
      element.style.maxHeight = `${available}px`;
      element.style.left = `${Math.max(EDGE, Math.min(left, window.innerWidth - width - EDGE))}px`;
      element.style.top = up ? "auto" : `${from.bottom + GAP}px`;
      element.style.bottom = up ? `${window.innerHeight - from.top + GAP}px` : "auto";
      element.style.transformOrigin = `${align === "end" ? "right" : "left"} ${up ? "bottom" : "top"}`;
    };
    place();
    const onPointer = (event: Event): void => {
      const target = event.target as Node;
      const { anchor: from, onClose: close } = latest.current;
      if (element.contains(target) || (!("x" in from) && from.current?.contains(target) === true)) return;
      close();
    };
    const onScroll = (event: Event): void => {
      if (!element.contains(event.target as Node)) place();
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", place);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", place);
    };
  }, [align]);

  return (
    <div
      ref={panel}
      {...(TOP_LAYER ? { popover: "manual" as const } : {})}
      className={`rg-popover-anim fixed inset-auto z-50 m-0 rounded-xl border border-border bg-elevated p-0 text-base text-fg shadow-popover ${scrolls ? "overflow-y-auto" : "flex flex-col overflow-hidden"} ${className}`}
    >
      {children}
    </div>
  );
}
