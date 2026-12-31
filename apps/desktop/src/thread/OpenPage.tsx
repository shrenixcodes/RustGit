import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { CloseKey } from "../components/CloseKey";
import { motionDuration, wholePixelEasing } from "../styles/motion";

const ENTRY_PX = 16;

interface OpenPageProps {
  /** Accessible name. */
  label: string;
  /** Where the lines of the history end. */
  left: number;
  onClose: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  children: ReactNode;
}

/** What is open, beside the lines of the history: they stay in sight and lead on to the next commit. */
export function OpenPage({ label, left, onClose, onKeyDown, children }: OpenPageProps) {
  const section = useRef<HTMLElement>(null);

  // Slide in with whole-pixel steps so the layout is final on frame 1 and motion stays crisp.
  useLayoutEffect(() => {
    const element: HTMLElement | null = section.current;
    const duration: number = motionDuration("base");
    if (element === null || duration === 0 || typeof element.animate !== "function") return;
    const animation: Animation = element.animate(
      {
        opacity: [0, 1],
        transform: [`translate3d(${ENTRY_PX}px, 0, 0)`, "translate3d(0, 0, 0)"],
      },
      { duration, easing: wholePixelEasing(duration)(ENTRY_PX) },
    );
    return () => animation.cancel();
  }, []);

  return (
    <section
      ref={section}
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ "--rg-page-left": `${left}px` } as CSSProperties}
      className="absolute inset-y-0 right-0 left-(--rg-page-left) bg-canvas max-[760px]:left-0"
    >
      <CloseKey title="Back to the history" onClick={onClose} className="absolute top-4 right-4 z-30" />
      {children}
    </section>
  );
}
