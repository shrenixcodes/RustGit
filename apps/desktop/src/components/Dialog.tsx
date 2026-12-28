import { useEffect, useId, useRef, type FormEvent, type ReactNode, type RefObject } from "react";
import { Button } from "./Button";

interface DialogProps {
  title: string;
  /** What has the keyboard first. */
  initialFocus: RefObject<HTMLElement | null>;
  busy: boolean;
  /** For a list or a path beside the question. */
  wide?: boolean;
  onCancel: () => void;
  children: ReactNode;
}

/**
 * A question or a short form on the native <dialog>: focus trap and Escape
 * come from the platform. The keyboard goes back to where it was.
 */
export function Dialog({ title, initialFocus, busy, wide = false, onCancel, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId: string = useId();

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null;
    const element: HTMLDialogElement | null = dialog.current;
    if (element === null) return;
    if (typeof element.showModal === "function" && !element.open) element.showModal();
    else element.setAttribute("open", "");
    initialFocus.current?.focus();
    return () => {
      if (typeof element.close === "function" && element.open) element.close();
      previousFocus?.focus();
    };
    // Only when it opens: the element with the first focus does not change.
  }, []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        // The answer belongs to this dialog, not to the sheet behind it.
        event.preventDefault();
        event.stopPropagation();
        if (!busy) onCancel();
      }}
      onKeyDown={(event) => {
        // Keys are for this question; what lies behind the dialog must not act on them, nor close on Escape.
        event.stopPropagation();
      }}
      onClick={(event) => event.stopPropagation()}
      className={`m-auto ${wide ? "w-[600px]" : "w-[460px]"} max-w-[calc(100vw-32px)] rounded-2xl border border-border bg-elevated p-6 text-base text-fg shadow-popover backdrop:bg-overlay`}
    >
      <h2 id={titleId} className="rg-title break-words">
        {title}
      </h2>
      {children}
    </dialog>
  );
}

interface DialogFormProps {
  /** Names what happens, such as "Create branch". */
  submitLabel: string;
  /** False as long as something is missing. */
  ready: boolean;
  busy?: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
}

/** The fields of a dialog and its two buttons. Enter in a field is the same as the button. */
export function DialogForm({ submitLabel, ready, busy = false, onSubmit, onCancel, children }: DialogFormProps) {
  return (
    <form
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        if (ready && !busy) onSubmit();
      }}
    >
      <div className="mt-4 space-y-4">{children}</div>
      <div className="mt-6 flex justify-end gap-2">
        <Button onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!ready || busy}>
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}

interface FormDialogProps extends DialogFormProps {
  title: string;
  wide?: boolean;
  initialFocus: RefObject<HTMLElement | null>;
}

/** A dialog that asks for something. */
export function FormDialog({ title, wide = false, initialFocus, ...form }: FormDialogProps) {
  return (
    <Dialog title={title} initialFocus={initialFocus} busy={form.busy === true} wide={wide} onCancel={form.onCancel}>
      <DialogForm {...form} />
    </Dialog>
  );
}
