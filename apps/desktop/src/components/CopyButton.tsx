import { Check, Copy } from "lucide-react";
import { IconButton } from "./Button";
import { useTimedFlag } from "./useTimedFlag";

/** Copies a text, and shows for a moment that it did. */
export function CopyButton({ value, label, className = "" }: { value: string; label: string; className?: string }) {
  const [copied, markCopied] = useTimedFlag();
  const copy = (): void => {
    void navigator.clipboard?.writeText(value).then(markCopied, () => {});
  };
  return (
    <IconButton label={copied ? "Copied" : label} onClick={copy} className={className}>
      {copied ? <Check aria-hidden className="rg-check-anim size-3.5 text-success" /> : <Copy aria-hidden className="size-3.5" />}
    </IconButton>
  );
}
