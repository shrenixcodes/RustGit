import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { motionDuration, wholePixelEasing } from "../styles/motion";

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
}

interface SegmentedControlProps<T extends string> {
  label: string;
  options: readonly SegmentOption<T>[];
  value: T | undefined;
  onChange: (value: T) => void;
  disabled?: boolean;
}

interface ThumbRect {
  left: number;
  width: number;
}

/** A switch with a few positions: the chosen one is the key in its track. Arrow keys move and select, as in native radio groups. */
export function SegmentedControl<T extends string>({ label, options, value, onChange, disabled = false }: SegmentedControlProps<T>) {
  const track = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const prevThumb = useRef<ThumbRect | null>(null);
  const animation = useRef<Animation | null>(null);
  const [measured, setMeasured] = useState<boolean>(false);

  const checkedIndex: number = options.findIndex((option) => option.value === value);
  const selected: number = Math.max(0, checkedIndex);
  const optionKey: string = options.map((option) => `${option.value}:${option.label}`).join("\0");

  useLayoutEffect(() => {
    const thumbEl: HTMLSpanElement | null = thumb.current;
    const activeBtn: HTMLButtonElement | null = checkedIndex >= 0 ? (buttons.current[checkedIndex] ?? null) : null;

    const place = (animate: boolean): void => {
      if (thumbEl === null || activeBtn === null || activeBtn.offsetWidth <= 0) {
        animation.current?.cancel();
        animation.current = null;
        prevThumb.current = null;
        setMeasured(false);
        return;
      }
      const next: ThumbRect = { left: activeBtn.offsetLeft, width: activeBtn.offsetWidth };
      const previous: ThumbRect | null = prevThumb.current;
      // Ignore initial ResizeObserver notifications when geometry did not change so slides are not cancelled.
      if (!animate && previous !== null && previous.left === next.left && previous.width === next.width) {
        return;
      }
      prevThumb.current = next;

      // Layout stays final in frame 1; only transform slides along whole screen pixels.
      thumbEl.style.width = `${next.width}px`;
      thumbEl.style.transform = `translate3d(${next.left}px, 0, 0)`;
      setMeasured(true);

      animation.current?.cancel();
      animation.current = null;
      if (!animate || previous === null) return;
      const delta: number = previous.left - next.left;
      if (delta === 0) return;
      const duration: number = motionDuration("fast");
      if (duration <= 0) return;
      const easing: string = wholePixelEasing(duration)(delta);
      animation.current = thumbEl.animate(
        [
          { transform: `translate3d(${previous.left}px, 0, 0)` },
          { transform: `translate3d(${next.left}px, 0, 0)` },
        ],
        { duration, easing },
      );
    };

    place(true);

    const trackEl: HTMLDivElement | null = track.current;
    if (trackEl === null || typeof ResizeObserver === "undefined") {
      return () => {
        animation.current?.cancel();
        animation.current = null;
      };
    }
    const observer = new ResizeObserver(() => place(false));
    observer.observe(trackEl);
    if (activeBtn !== null) observer.observe(activeBtn);
    return () => {
      observer.disconnect();
      animation.current?.cancel();
      animation.current = null;
    };
  }, [checkedIndex, optionKey]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const step: number = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next: number = (selected + step + options.length) % options.length;
    const option: SegmentOption<T> | undefined = options[next];
    if (option === undefined) return;
    onChange(option.value);
    buttons.current[next]?.focus();
  };

  return (
    <div ref={track} role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="relative inline-flex h-7 shrink-0 gap-0.5 rounded-lg bg-fill p-0.75 inset-ring inset-ring-border">
      <span
        ref={thumb}
        aria-hidden="true"
        data-segment-thumb=""
        className={measured && checkedIndex >= 0 ? "rg-key rg-key-flat pointer-events-none absolute top-0.75 left-0 h-5 rounded-md" : "hidden"}
      />
      {options.map((option, index) => {
        const checked: boolean = option.value === value;
        const staticKey: boolean = checked && !measured;
        return (
          <button
            key={option.value}
            ref={(element) => {
              buttons.current[index] = element;
            }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={index === selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            // It answers as high as the track.
            className={`relative z-10 h-5 rounded-md px-2.5 before:absolute before:-inset-x-px before:-top-0.75 before:-bottom-1.25 text-sm font-semibold whitespace-nowrap focus-visible:outline-offset-1 ${
              staticKey
                ? "rg-key rg-key-flat"
                : checked
                  ? disabled
                    ? "text-key-sub"
                    : "text-fg"
                  : "text-fg-muted transition-colors enabled:hover:text-fg"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
