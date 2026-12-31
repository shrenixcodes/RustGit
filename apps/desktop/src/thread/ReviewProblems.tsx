import { X } from "lucide-react";
import { Button, IconButton } from "../components/Button";
import { ErrorNotice } from "../components/ErrorNotice";
import type { IpcError } from "../services/ipc";

interface ReviewProblemsProps {
  stale: boolean;
  error: IpcError | null;
  truncated: boolean;
  onDismissStale: () => void;
  onResetError: () => void;
}

/** Displays stale-diff warnings, staging errors, and status truncation notices above the review list. */
export function ReviewProblems({ stale, error, truncated, onDismissStale, onResetError }: ReviewProblemsProps) {
  return (
    <>
      {stale ? (
        <div role="alert" className="flex shrink-0 items-center gap-2 pr-5 pb-2 text-warning">
          <p className="min-w-0 flex-1">The file changed since this diff was read, so nothing was done. This is how it looks now.</p>
          <IconButton label="Dismiss notice" onClick={onDismissStale}>
            <X aria-hidden className="size-4" />
          </IconButton>
        </div>
      ) : (
        error !== null && (
          <div className="shrink-0 pr-5 pb-2">
            <ErrorNotice title="Nothing was changed" error={error} actions={<Button onClick={onResetError}>Close</Button>} />
          </div>
        )
      )}
      {truncated && (
        <p role="status" className="shrink-0 pr-5 pb-2 text-warning">
          There are more changes than RustGit reads at once, so files are missing from this list.
        </p>
      )}
    </>
  );
}
