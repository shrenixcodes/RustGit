import { forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import { useField } from "./Page";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  icon?: ReactNode;
  action?: ReactNode;
}

/** The frame of every field one types into; textareas use it as well. */
export const FIELD =
  "rounded-lg border border-border-control bg-canvas transition-colors focus-within:border-focus focus-within:outline-1 focus-within:outline-focus";

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  { icon, action, className = "", ...props },
  ref,
) {
  const { id, hintId, invalid } = useField();
  return (
    <div className={`flex h-8 items-center gap-2 px-2.5 has-disabled:border-border has-disabled:bg-transparent ${FIELD} ${className}`}>
      {icon && <span className="shrink-0 text-fg-muted">{icon}</span>}
      <input ref={ref} id={id} aria-describedby={hintId} aria-invalid={invalid || undefined} className="h-full min-w-0 flex-1 bg-transparent text-fg outline-none disabled:text-fg-muted" {...props} />
      {action && <div className="flex shrink-0 items-center gap-1">{action}</div>}
    </div>
  );
});

/** One of a few choices, in the frame of a field. */
export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select(props, ref) {
  const { id, hintId } = useField();
  return <select ref={ref} id={id} aria-describedby={hintId} className={`h-8 w-full px-2 text-fg ${FIELD}`} {...props} />;
});
