import type { ReactNode } from "react";

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** Shown while the pointer rests on it. */
  title?: string | undefined;
  children: ReactNode;
  className?: string;
}

/** A box to tick with its words; both answer to the pointer. */
export function Checkbox({ checked, onChange, disabled = false, title, children, className = "" }: CheckboxProps) {
  return (
    <label title={title} className={`flex min-h-7 w-fit items-center gap-2 ${className}`}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} className="size-4" />
      <span>{children}</span>
    </label>
  );
}
