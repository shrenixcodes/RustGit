import { useEffect, useRef, useState } from "react";
import { Check, TriangleAlert, X } from "lucide-react";
import { Button, IconButton } from "../components/Button";
import { useNotices, type Notice } from "../stores/notices";

/** How long "done" stays: long enough to read a sentence and to reach its button. */
export const NOTICE_MS = 6_000;
/** With a button there is also something to decide. */
export const NOTICE_WITH_BUTTON_MS = 12_000;
/** Promotes the status region into the top layer so clipped/transformed modal dialogs cannot crop it. */
const TOP_LAYER: boolean = typeof HTMLElement !== "undefined" && "popover" in HTMLElement.prototype;

/**
 * What just happened, in one sentence at the bottom of the window. The region
 * is always there, so that screen readers notice when something is said in it.
 */
export function NoticeRegion() {
  const notice: Notice | null = useNotices((state) => state.notice);
  const region = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element: HTMLDivElement | null = region.current;
    if (!TOP_LAYER || element === null) return;
    const promote = (): void => {
      if (!element.isConnected) return;
      try {
        if (element.matches(":popover-open")) element.hidePopover();
        element.showPopover();
      } catch {
        // Ignore when detached or unsupported in the current environment.
      }
    };
    promote();
    // Re-promote after parent dialog `showModal()` effects in the same commit.
    queueMicrotask(promote);
  }, [notice]);

  return (
    <div
      ref={region}
      {...(TOP_LAYER ? { popover: "manual" as const } : {})}
      role="status"
      aria-live="polite"
      className="pointer-events-none fixed inset-x-0 top-auto bottom-6 z-50 m-0 flex w-full max-w-none justify-center overflow-visible border-0 bg-transparent px-6 py-0"
    >
      {notice !== null && <Pill key={notice.id} notice={notice} />}
    </div>
  );
}

function Pill({ notice }: { notice: Notice }) {
  const dismiss = useNotices((state) => state.dismiss);
  // Nobody loses a sentence that is being read, or a button on the way to it.
  const [held, setHeld] = useState<boolean>(false);
  const { id, text, tone, action } = notice;
  const time: number = action === undefined ? NOTICE_MS : NOTICE_WITH_BUTTON_MS;
  useEffect(() => {
    if (tone !== "done" || held) return;
    const timer: number = window.setTimeout(() => dismiss(id), time);
    return () => window.clearTimeout(timer);
  }, [id, tone, held, time, dismiss]);

  return (
    <div
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
      className="rg-notice-anim pointer-events-auto flex max-w-[72ch] items-center gap-3 rounded-xl border border-border bg-elevated py-1.5 pr-1.5 pl-3.5 shadow-popover"
    >
      {tone === "done" ? <Check aria-hidden className="size-4 shrink-0 text-success" /> : <TriangleAlert aria-hidden className="size-4 shrink-0 text-warning" />}
      {/* What a hook has to say can be long: the button leads to all of it. */}
      <p data-selectable className="my-1 line-clamp-4 min-w-0 break-words">
        {text}
      </p>
      <div className="flex shrink-0 items-center gap-0.5">
        {action !== undefined && (
          <Button
            variant="text"
            onClick={() => {
              dismiss(id);
              action.run();
            }}
          >
            {action.label}
          </Button>
        )}
        <IconButton label="Close this message" onClick={() => dismiss(id)}>
          <X aria-hidden className="size-3.5" />
        </IconButton>
      </div>
    </div>
  );
}
