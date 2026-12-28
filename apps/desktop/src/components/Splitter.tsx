import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { PANEL_LIMITS, usePreferences, type PanelId } from "../stores/preferences";

const KEY_STEP = 16;

/**
 * The gap above a panel, which makes the panel higher or lower (WAI-ARIA
 * window splitter): drag, arrow keys (16 px), Home and End for the limits,
 * double-click for the usual height. The preferences remember it.
 */
export function Splitter({ panel, label }: { panel: PanelId; label: string }) {
  const size: number = usePreferences((state) => state.sizes[panel]);
  const setSize = usePreferences((state) => state.setSize);
  const resetSize = usePreferences((state) => state.resetSize);
  const drag = useRef<{ start: number; size: number } | null>(null);
  const limits = PANEL_LIMITS[panel];

  const onPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { start: event.clientY, size };
  };
  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (drag.current !== null) setSize(panel, drag.current.size + drag.current.start - event.clientY);
  };
  const onPointerUp = (event: PointerEvent<HTMLDivElement>): void => {
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const heights: Record<string, number> = { ArrowUp: size + KEY_STEP, ArrowDown: size - KEY_STEP, Home: limits.min, End: limits.max };
    const next: number | undefined = heights[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setSize(panel, next);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="horizontal"
      aria-valuenow={size}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      title={`${label} (double-click for the usual height)`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onDoubleClick={() => resetSize(panel)}
      onKeyDown={onKeyDown}
      // The gap is 8 px; it can be grabbed 4 px above and below it, too.
      className="group/splitter relative z-10 -my-1 flex h-4 shrink-0 cursor-row-resize touch-none items-center justify-center outline-none"
    >
      <span
        aria-hidden
        className="h-1 w-10 rounded-full bg-border-control opacity-0 transition group-hover/splitter:opacity-100 group-focus-visible/splitter:bg-focus group-focus-visible/splitter:opacity-100 group-active/splitter:bg-fg"
      />
    </div>
  );
}
