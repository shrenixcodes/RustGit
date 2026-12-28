import { useLayoutEffect, useRef, type CSSProperties } from "react";
import type { Work } from "./useWork";

/** Side of a square and the way to the next one, in px. */
const SQUARE = 6;
const STEP = 8;
/** Six columns walk when nobody knows how far it is, at this pace. */
const WALKING = 6;
const STEP_MS = 50;

/**
 * Squares that light up with Git's own counts. Without counts a few of them
 * walk along, or glow in place with reduced motion: they never stand still at
 * a length that looks like progress.
 */
export function ProgressSquares({ work, rows = 1, className = "" }: { work: Pick<Work, "label" | "phase" | "progress">; rows?: number; className?: string }) {
  const { label, phase, progress } = work;
  const element = useRef<HTMLDivElement>(null);
  const fraction: number | null = progress !== null && progress.total > 0 ? Math.min(1, progress.current / progress.total) : null;

  useLayoutEffect(() => {
    const frame: HTMLDivElement | null = element.current;
    if (frame === null) return;
    // Whole steps, so that the squares that walk always stand on the others.
    const steps: number = Math.ceil(frame.clientWidth / STEP) + WALKING;
    frame.style.setProperty("--rg-run-steps", String(steps));
    frame.style.setProperty("--rg-run-way", `${(steps - WALKING) * STEP}px`);
    frame.style.setProperty("--rg-run-time", `${steps * STEP_MS}ms`);
  }, []);

  return (
    <div
      ref={element}
      role="progressbar"
      aria-label={label}
      aria-valuemin={fraction === null ? undefined : 0}
      aria-valuemax={fraction === null ? undefined : progress?.total}
      aria-valuenow={fraction === null ? undefined : progress?.current}
      aria-valuetext={phase ?? "starting"}
      style={{ height: rows * STEP - (STEP - SQUARE) }}
      className={`rg-squares relative overflow-hidden ${className}`}
    >
      {fraction === null ? <div className="rg-run h-full" /> : <div className="rg-done h-full" style={{ "--rg-done": `${Math.round(fraction * 1000) / 10}%` } as CSSProperties} />}
    </div>
  );
}
