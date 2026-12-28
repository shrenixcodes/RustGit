import { createContext, useContext, useId, useMemo, type ReactNode } from "react";
import { PAGE_SCROLLER } from "./scroller";

/** A page over the history: its name, one sentence about what it is for, and its content. */
export function Page({ title, note, children }: { title: string; note?: ReactNode; children?: ReactNode }) {
  return (
    <div {...PAGE_SCROLLER} className="rg-scroller min-h-0 flex-1">
      {/* The right side is free for the key that closes: it stays where it is while the page scrolls. */}
      <div className="pt-4.5 pr-16 pb-10 pl-8">
        <h1 className="rg-page-title text-fg">{title}</h1>
        {note !== undefined && <p className="mt-1 max-w-[72ch] text-fg-secondary">{note}</p>}
        <div className="mt-6 space-y-8">{children}</div>
      </div>
    </div>
  );
}

/** A part of a page under its own heading. */
export function Section({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <div className="flex min-h-7 items-center gap-4">
        <h2 className="rg-heading text-fg">{title}</h2>
        {action !== undefined && <div className="ml-auto flex items-center gap-1">{action}</div>}
      </div>
      {note !== undefined && <p className="mb-2 max-w-[72ch] text-fg-muted">{note}</p>}
      {children}
    </section>
  );
}

/** What a control has to know about the `Field` it is in: what its name points at, and the text below it. */
interface FieldParts {
  id?: string | undefined;
  hintId?: string | undefined;
  invalid?: boolean;
}
const FieldContext = createContext<FieldParts>({});
export const useField = (): FieldParts => useContext(FieldContext);

interface FieldProps {
  label: string;
  /** What helps to fill it in. Given but empty, it keeps its line free, so that nothing moves when it comes. */
  hint?: ReactNode;
  /** Why what was typed will not do. */
  problem?: string | null;
  className?: string;
  /** An `Input` or a `Select`. */
  children: ReactNode;
}

/** A name above the control it belongs to, and a line of help below. */
export function Field({ label, hint, problem = null, className = "", children }: FieldProps) {
  const id: string = useId();
  const hintId: string = `${id}-hint`;
  const invalid: boolean = problem !== null;
  const parts: FieldParts = useMemo(() => ({ id, hintId: invalid || hint ? hintId : undefined, invalid }), [id, hintId, invalid, hint]);
  return (
    <div className={className}>
      <label htmlFor={id} className="mb-1 block w-fit text-sm text-fg-secondary">
        {label}
      </label>
      <FieldContext value={parts}>{children}</FieldContext>
      {invalid ? (
        <p id={hintId} role="alert" className="mt-1 text-sm text-danger">
          {problem}
        </p>
      ) : (
        hint !== undefined && (
          <div id={hintId} className="mt-1 min-h-4.5 text-sm text-fg-muted">
            {hint}
          </div>
        )
      )}
    </div>
  );
}
