import { formatShortcut } from "../app/shortcuts";

/** Renders a keyboard shortcut such as "Mod+K" with the platform's modifier name. */
export function Kbd({ shortcut, plain = false }: { shortcut: string; plain?: boolean }) {
  return (
    <kbd className={`inline-flex shrink-0 font-sans text-xs ${plain ? "text-fg-muted" : "rounded-sm bg-fill px-1.5 py-0.5 font-medium text-fg-secondary"}`}>
      {formatShortcut(shortcut)}
    </kbd>
  );
}
