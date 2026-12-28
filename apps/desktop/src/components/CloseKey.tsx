import { X } from "lucide-react";
import { formatShortcut } from "../app/shortcuts";

/** The key in the corner of whatever lies over the history. */
export function CloseKey({ title, onClick, className = "" }: { title: string; onClick: () => void; className?: string }) {
  return (
    <button type="button" aria-label="Close" title={`${title} (${formatShortcut("Escape")})`} onClick={onClick} className={`rg-key flex h-6.75 w-7.5 items-center justify-center rounded-lg ${className}`}>
      <X aria-hidden strokeWidth={2} className="size-4" />
    </button>
  );
}
