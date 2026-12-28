import { useRef, type KeyboardEvent } from "react";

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

/** A switch with a few positions: the chosen one is the key in its track. Arrow keys move and select, as in native radio groups. */
export function SegmentedControl<T extends string>({ label, options, value, onChange, disabled = false }: SegmentedControlProps<T>) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const selected: number = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );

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
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="inline-flex h-7 shrink-0 gap-0.5 rounded-lg bg-fill p-0.75 inset-ring inset-ring-border">
      {options.map((option, index) => {
        const checked: boolean = option.value === value;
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
            className={`relative h-5 rounded-md px-2.5 before:absolute before:-inset-x-px before:-top-0.75 before:-bottom-1.25 text-sm font-semibold whitespace-nowrap focus-visible:outline-offset-1 ${checked ? "rg-key rg-key-flat" : "text-fg-muted transition-colors enabled:hover:text-fg"}`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
