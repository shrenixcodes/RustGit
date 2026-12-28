import type { ReactNode } from "react";
import { formatShortcut } from "./shortcuts";

/** Shape of the three keys between the display and the large ones. */
export const smallKey = (compact: boolean): string => `rg-key relative flex shrink-0 items-center justify-center rounded-lg ${compact ? "h-8.75 w-9" : "h-6.5 w-9.5"}`;

interface SmallKeyProps {
  /** Accessible name; also shown as the tooltip. */
  label: string;
  shortcut: string;
  compact: boolean;
  /** It stays down as long as it is on. */
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}

/** A key that is on or off. */
export function SmallKey({ label, shortcut, compact, pressed, onClick, children }: SmallKeyProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      title={`${label} (${formatShortcut(shortcut)})`}
      // Whatever has the keyboard keeps it until the key has done its work.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={smallKey(compact)}
    >
      {children}
    </button>
  );
}
