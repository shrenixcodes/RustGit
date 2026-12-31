import { Button } from "../components/Button";
import { ErrorNotice } from "../components/ErrorNotice";

export interface ThreadEndProps {
  state: "reading" | "failed" | "stuck" | "no match" | "empty" | "more" | "all";
  error: Parameters<typeof ErrorNotice>[0]["error"] | null;
  shallow: boolean;
  onRetry: () => void;
  onClear: () => void;
}

/** What comes after the last row. */
export function ThreadEnd({ state, error, shallow, onRetry, onClear }: ThreadEndProps) {
  switch (state) {
    case "reading":
      return <p className="rg-late py-2 text-fg-muted">Reading the history…</p>;
    case "failed":
      return error === null ? null : <ErrorNotice title="Could not read the history" error={error} actions={<Button onClick={onRetry}>Try again</Button>} />;
    case "stuck":
      return error === null ? null : <ErrorNotice title="Could not read further back" error={error} actions={<Button onClick={onRetry}>Try again</Button>} />;
    case "no match":
      return (
        <div className="py-4">
          <p className="rg-title">No commit matches</p>
          <p className="mt-1 max-w-[64ch] text-fg-secondary">
            Every word has to be in the commit message. You can also type a commit id, or narrow the search with author:ada, branch:main, since:2026-01-31 or until:2026-02-28.
          </p>
          <Button className="mt-4" onClick={onClear}>
            Clear search
          </Button>
        </div>
      );
    case "empty":
      return <p className="py-2 text-fg-muted">No commits yet. The first one starts the history.</p>;
    case "more":
      return <p className="rg-late py-2 text-fg-muted">Reading further back…</p>;
    case "all":
      return shallow ? <p className="py-2 text-fg-muted">The history goes further back, but this copy was made without the older commits.</p> : null;
  }
}
