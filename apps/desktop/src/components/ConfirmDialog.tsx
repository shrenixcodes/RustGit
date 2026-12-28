import { useRef, type ReactNode } from "react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";

interface ConfirmDialogProps {
  title: string;
  children: ReactNode;
  /** Names the action, e.g. "Discard 3 lines". Never "OK". */
  confirmLabel: string;
  /** Where "Cancel" could be taken for something else. */
  cancelLabel?: string;
  destructive?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Asks before something happens. Cancel has the initial focus when something
 * would be lost, so that Enter never does that by accident; otherwise Enter
 * goes ahead.
 */
export function ConfirmDialog({ title, children, confirmLabel, cancelLabel = "Cancel", destructive = false, busy = false, onConfirm, onCancel }: ConfirmDialogProps) {
  const cancel = useRef<HTMLButtonElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  return (
    <Dialog title={title} initialFocus={destructive ? cancel : confirm} busy={busy} onCancel={onCancel}>
      <div className="mt-2 space-y-2 break-words text-fg-secondary">{children}</div>
      <div className="mt-6 flex justify-end gap-2">
        <Button ref={cancel} onClick={onCancel} disabled={busy}>
          {cancelLabel}
        </Button>
        <Button ref={confirm} variant={destructive ? "danger" : "primary"} onClick={onConfirm} disabled={busy}>
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
