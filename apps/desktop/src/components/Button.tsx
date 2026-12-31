import { forwardRef, useImperativeHandle, useRef, useState, type ButtonHTMLAttributes, type MouseEvent } from "react";
import { formatShortcut } from "../app/shortcuts";

/**
 * primary: the orange key for the next step, at most once per view. secondary:
 * a key beside it. text: a word that does something, for rows and lists.
 * danger: confirms a loss, in dialogs only; danger-text leads to such a dialog.
 */
type Variant = "primary" | "secondary" | "text" | "danger" | "danger-text";

const SHAPE: Record<Variant, string> = {
  primary: "rg-key px-4",
  secondary: "rg-key px-3.5",
  text: "px-2",
  danger: "rg-key px-4",
  "danger-text": "px-2",
};

const ON: Record<Variant, string> = {
  primary: "rg-key-accent",
  secondary: "",
  text: "text-action transition-colors hover:bg-fill",
  danger: "rg-key-danger",
  "danger-text": "text-danger transition-colors hover:bg-fill",
};

/** Not available: readable, but nothing invites a click. Late, so that a quick operation does not flicker. */
const OFF: Record<Variant, string> = {
  primary: "",
  secondary: "",
  text: "text-fg-muted transition-colors delay-150",
  danger: "",
  "danger-text": "text-fg-muted transition-colors delay-150",
};

type NativeProps = ButtonHTMLAttributes<HTMLButtonElement>;

/**
 * A button that has the keyboard keeps it: while it is not available it says
 * so (`aria-disabled`) and ignores clicks. A disabled element would drop the
 * focus onto the page, and every key after that would go nowhere.
 */
export function useAvailability(disabled: boolean | undefined, onClick: NativeProps["onClick"], onBlur?: NativeProps["onBlur"]) {
  const element = useRef<HTMLButtonElement>(null);
  const released = useRef<boolean>(false);
  const [, setTick] = useState<number>(0);
  if (disabled !== true) {
    released.current = false;
  }
  const held: boolean = !released.current && disabled === true && element.current !== null && document.activeElement === element.current;
  const props: NativeProps = held
    ? {
        "aria-disabled": true,
        onClick: (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
        },
        onBlur: (event) => {
          // Drop aria-disabled once focus leaves so native disabled takes over immediately.
          released.current = true;
          setTick((tick) => tick + 1);
          onBlur?.(event);
        },
      }
    : { disabled, onClick, onBlur };
  return { element, props };
}

interface ButtonProps extends NativeProps {
  variant?: Variant;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", className = "", type = "button", disabled, onClick, onBlur, ...props },
  ref,
) {
  const availability = useAvailability(disabled, onClick, onBlur);
  useImperativeHandle(ref, () => availability.element.current as HTMLButtonElement);
  return (
    <button
      ref={availability.element}
      type={type}
      className={`rg-control inline-flex shrink-0 items-center justify-center gap-1.5 rounded-lg font-semibold whitespace-nowrap ${SHAPE[variant]} ${(disabled === true ? OFF : ON)[variant]} ${className}`}
      {...props}
      {...availability.props}
    />
  );
});

interface IconButtonProps extends Omit<NativeProps, "aria-label" | "title"> {
  /** Accessible name; also shown as the tooltip. */
  label: string;
  /** Optional shortcut shown in the tooltip, in shortcuts.ts notation ("Mod+I"). */
  shortcut?: string;
  pressed?: boolean;
}

/** Icon-only button. Always has an accessible name and a tooltip. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, shortcut, pressed, className = "", type = "button", disabled, onClick, onBlur, ...props },
  ref,
) {
  const availability = useAvailability(disabled, onClick, onBlur);
  useImperativeHandle(ref, () => availability.element.current as HTMLButtonElement);
  const tone: string = disabled === true ? "text-fg-muted opacity-60 delay-150" : "text-fg-secondary hover:bg-fill hover:text-fg aria-pressed:bg-fill aria-pressed:text-fg";
  return (
    <button
      ref={availability.element}
      type={type}
      aria-label={label}
      aria-pressed={pressed}
      title={shortcut === undefined ? label : `${label} (${formatShortcut(shortcut)})`}
      className={`inline-flex size-7 shrink-0 items-center justify-center rounded-lg transition-[color,opacity] ${tone} ${className}`}
      {...props}
      {...availability.props}
    />
  );
});
