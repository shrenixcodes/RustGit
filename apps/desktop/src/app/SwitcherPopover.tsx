import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Popover } from "../components/Popover";

interface SwitcherPopoverProps {
  open: boolean;
  anchor: RefObject<HTMLElement | null>;
  onDismiss: () => void;
  children: (onClose: () => void) => ReactNode;
}

/**
 * Shared popover container for top-bar switchers (`BranchSwitcher`,
 * `RepositorySwitcher`). Restores focus to the trigger when closed via keyboard
 * toggle (e.g. Mod+B / Mod+P) as well as Escape or selecting an item, without
 * stealing focus on outside pointer clicks or when another dialog opens.
 */
export function SwitcherPopover({ open, anchor, onDismiss, children }: SwitcherPopoverProps) {
  const wasOpen = useRef<boolean>(open);
  const dismissedByPointer = useRef<boolean>(false);

  useEffect(() => {
    const closing: boolean = wasOpen.current && !open;
    wasOpen.current = open;
    if (open) {
      dismissedByPointer.current = false;
      return;
    }
    if (!closing) return;
    const pointerDismiss: boolean = dismissedByPointer.current;
    dismissedByPointer.current = false;
    if (pointerDismiss) return;
    // Only reclaim focus if nothing else (e.g. an opened dialog or sheet) took it.
    const active: Element | null = document.activeElement;
    if (active === null || active === document.body || active === anchor.current) {
      anchor.current?.focus();
    }
  }, [open, anchor]);

  if (!open) return null;

  const closeAndFocus = (): void => {
    dismissedByPointer.current = false;
    onDismiss();
    anchor.current?.focus();
  };
  const dismissFromOutside = (): void => {
    dismissedByPointer.current = true;
    onDismiss();
  };

  return (
    <Popover anchor={anchor} onClose={dismissFromOutside} scrolls={false} className="w-[min(440px,calc(100vw-16px))]">
      {children(closeAndFocus)}
    </Popover>
  );
}
