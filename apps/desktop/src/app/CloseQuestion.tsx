import { useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { closeWindow, onCloseRequest } from "../services/window";
import { useActivity } from "../stores/activity";

/** What ends sooner than this is over before anybody could read a question. */
export const WORTH_ASKING_MS = 1_000;
/** A sync is a pull and then a push; the push starts right after the pull. */
export const QUIET_MS = 300;

/**
 * Closing the window while Git is still at work closes it as soon as that is
 * done, or at once for those who do not want to wait. After a failure the
 * window stays, so that somebody can read what went wrong.
 */
export function CloseQuestion() {
  const label: string | null = useActivity((state) => state.operations.find((record) => record.outcome === "running" && !record.background)?.label ?? null);
  const busy: boolean = label !== null;
  const [closing, setClosing] = useState<boolean>(false);
  const failuresBefore = useRef<number>(0);
  const lastLabel = useRef<string>("");
  if (label !== null) lastLabel.current = label;

  useEffect(() => {
    if (!busy) return;
    let stop = (): void => {};
    const timer: number = window.setTimeout(() => {
      stop = onCloseRequest(() => {
        failuresBefore.current = useActivity.getState().unseenFailures;
        setClosing(true);
      });
    }, WORTH_ASKING_MS);
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [busy]);

  useEffect(() => {
    if (!closing || busy) return;
    if (useActivity.getState().unseenFailures > failuresBefore.current) {
      setClosing(false);
      return;
    }
    const timer: number = window.setTimeout(closeWindow, QUIET_MS);
    return () => window.clearTimeout(timer);
  }, [closing, busy]);

  if (!closing) return null;
  return (
    <ConfirmDialog title="Git is still at work" cancelLabel="Keep open" confirmLabel="Close now" destructive onCancel={() => setClosing(false)} onConfirm={closeWindow}>
      <p>
        <b className="font-semibold text-fg">{lastLabel.current}</b> is not finished. RustGit closes as soon as it is.
      </p>
      <p>If you close it now, you will not see how it ends.</p>
    </ConfirmDialog>
  );
}
