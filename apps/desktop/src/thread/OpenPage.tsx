import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import { CloseKey } from "../components/CloseKey";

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
  return (
    <section
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{ "--rg-page-left": `${left}px` } as CSSProperties}
      className="rg-page-anim absolute inset-y-0 right-0 left-(--rg-page-left) bg-canvas max-[760px]:left-0"
    >
      <CloseKey title="Back to the history" onClick={onClose} className="absolute top-4 right-4 z-30" />
      {children}
    </section>
  );
}
