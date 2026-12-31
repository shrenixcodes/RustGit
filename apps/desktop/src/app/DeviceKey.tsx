import type { LucideIcon } from "lucide-react";
import { useAvailability } from "../components/Button";
import { formatShortcut } from "./shortcuts";

const TONES = { light: "", dark: "rg-key-dark", accent: "rg-key-accent" } as const;

export interface DeviceKeyProps {
  icon: LucideIcon;
  /** What it does, as it is printed on the key. */
  label: string;
  /** What that means right now: "3 commits". */
  sub: string;
  tone?: keyof typeof TONES;
  /** There is something to do for this key. */
  lit?: boolean;
  /** It is at it. */
  busy?: boolean;
  /** One line high, without the second line of text. */
  compact: boolean;
  disabled?: boolean;
  /** The whole sentence, for the tooltip. */
  title: string;
  shortcut?: string;
  onClick: () => void;
}

/** One of the four keys beside the display. Its light says whether there is something to do. */
export function DeviceKey({ icon: Icon, label, sub, tone = "light", lit = false, busy = false, compact, disabled = false, title, shortcut, onClick }: DeviceKeyProps) {
  const { element, props } = useAvailability(disabled, onClick);
  const light = <span aria-hidden data-lit={lit || undefined} data-busy={busy || undefined} className="rg-led shrink-0" />;
  const common = {
    ref: element,
    type: "button" as const,
    "aria-label": `${label.charAt(0).toUpperCase()}${label.slice(1)}${sub === "" ? "" : `, ${sub}`}`,
    title: shortcut === undefined ? title : `${title} (${formatShortcut(shortcut)})`,
    ...props,
  };
  if (compact) {
    return (
      <button {...common} className={`rg-key ${TONES[tone]} flex h-8.5 min-w-11 items-center justify-center gap-1.5 rounded-lg px-2.5 text-base font-semibold`}>
        <Icon aria-hidden strokeWidth={1.9} className="size-4 shrink-0" />
        <span className="max-[760px]:hidden">{label}</span>
        {light}
      </button>
    );
  }
  return (
    <button {...common} className={`rg-key rg-key-large ${TONES[tone]} flex h-24.25 w-26 flex-col rounded-[11px] px-3.25 pt-3 pb-2.25 text-left max-[1040px]:w-23 max-[1040px]:px-2.75`}>
      <span className="flex w-full flex-1 justify-between">
        <Icon aria-hidden strokeWidth={1.8} className="size-4.5" />
        {light}
      </span>
      <span className="text-[18px] leading-[22px] font-semibold tracking-[-0.015em]">{label}</span>
      <span className="rg-figures -mr-2 h-[17px] truncate text-[13px] leading-[17px] text-key-sub">{sub}</span>
    </button>
  );
}
