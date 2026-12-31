import { useEffect, useState, type ReactNode } from "react";
import { Check, X } from "lucide-react";
import { Button, IconButton } from "../components/Button";
import { CopyButton } from "../components/CopyButton";
import { ErrorNotice } from "../components/ErrorNotice";
import { SegmentedControl, type SegmentOption } from "../components/SegmentedControl";
import { Splitter } from "../components/Splitter";
import { useCommandHistory, useRepositories } from "../services/queries";
import type { CommandRecord } from "../services/types";
import { useActivity, type OperationRecord } from "../stores/activity";
import { formatClock } from "../features/history/time";
import { usePreferences } from "../stores/preferences";
import { useWorkspace } from "../stores/workspace";
import { useCompact } from "./useCompact";

type View = "operations" | "commands";

const VIEWS: readonly SegmentOption<View>[] = [
  { value: "operations", label: "What happened" },
  { value: "commands", label: "Git commands" },
];

/** A second sheet below the history: what RustGit did, how it ended, and the Git commands behind it (redacted by the backend). */
export function ActivityPanel() {
  const [view, setView] = useState<View>("operations");
  const height: number = usePreferences((state) => state.sizes.activity);
  const compact: boolean = useCompact();
  const setActivityOpen = usePreferences((state) => state.setActivityOpen);
  const unseenFailures: number = useActivity((state) => state.unseenFailures);
  const markSeen = useActivity((state) => state.markSeen);
  const finished: boolean = useActivity((state) => state.operations.some((record) => record.outcome !== "running"));
  const clear = useActivity((state) => state.clear);

  // Failures are "seen" while the panel is open.
  useEffect(() => {
    if (unseenFailures > 0) markSeen();
  }, [unseenFailures, markSeen]);

  return (
    <>
      <Splitter panel="activity" label="Resize activity panel" />
      <section
        aria-label="Activity"
        style={{ height: `min(${height}px, calc(100vh - 180px))` }}
        className={`rg-notice-anim flex shrink-0 flex-col overflow-hidden rounded-xl bg-surface ${compact ? "mx-2.5 mb-2.5" : "mx-4 mb-3.5"}`}
      >
        <header className="flex shrink-0 items-center gap-2 py-2 pr-2 pl-3">
          <SegmentedControl label="Activity view" options={VIEWS} value={view} onChange={setView} />
          <span className="flex-1" />
          {view === "operations" && (
            <Button variant="text" onClick={clear} disabled={!finished}>
              Clear
            </Button>
          )}
          <IconButton label="Close activity panel" shortcut="Mod+J" onClick={() => setActivityOpen(false)}>
            <X aria-hidden className="size-4" />
          </IconButton>
        </header>
        {view === "operations" ? <Operations /> : <Commands />}
      </section>
    </>
  );
}

const Nothing = ({ children }: { children: ReactNode }) => <p className="px-5 py-3 text-fg-muted">{children}</p>;

/** One thing that was done: when, what, how it ended and how long it took. */
function Entry({ startedAt, end, duration, trouble, calm = false, children }: { startedAt: number; end: ReactNode; duration: number | null; trouble: string | null; calm?: boolean; children: ReactNode }) {
  return (
    <li className="px-5 hover:bg-hover">
      <div className="flex min-h-7 items-center gap-4">
        <time dateTime={new Date(startedAt).toISOString()} className="rg-figures w-22 shrink-0 text-sm whitespace-nowrap text-fg-muted">
          {formatClock(startedAt)}
        </time>
        {children}
        <span className="ml-auto shrink-0">{end}</span>
        <span className="rg-figures w-16 shrink-0 text-right text-sm text-fg-muted">{duration === null ? "" : formatDuration(duration)}</span>
      </div>
      {trouble !== null && trouble !== "" && (
        <p data-selectable className={`rg-code mb-2 ml-26 rounded-lg px-3 py-1.5 break-words whitespace-pre-wrap text-fg ${calm ? "bg-fill" : "bg-del"}`}>
          {trouble}
        </p>
      )}
    </li>
  );
}

const ENDS: Record<OperationRecord["outcome"], ReactNode> = {
  running: <span className="text-fg-muted">running</span>,
  succeeded: <Check aria-label="done" className="size-4 text-success" />,
  stopped: <span className="font-semibold text-warning">waits for you</span>,
  cancelled: <span className="text-fg-muted">cancelled</span>,
  failed: <span className="font-semibold text-danger">failed</span>,
};

function Operations() {
  const operations: OperationRecord[] = useActivity((state) => state.operations);
  const repositories = useRepositories();
  if (operations.length === 0) return <Nothing>Nothing yet since RustGit was started.</Nothing>;
  return (
    <ol aria-label="What happened" className="min-h-0 flex-1 overflow-y-auto pb-2">
      {operations.map(({ id, label, repositoryId, startedAt, finishedAt, outcome, error, waitsFor }) => (
        <Entry key={id} startedAt={startedAt} end={ENDS[outcome]} duration={finishedAt === null ? null : finishedAt - startedAt} trouble={error?.message ?? waitsFor} calm={error === null}>
          <span title={label} className="min-w-0 truncate">
            {label}
          </span>
          <span className="min-w-0 shrink-[3] truncate text-fg-muted">{repositories.data?.find((entry) => entry.id === repositoryId)?.name}</span>
        </Entry>
      ))}
    </ol>
  );
}

function Commands() {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const history = useCommandHistory(repositoryId, true);
  if (history.isPending) return <p className="rg-late px-5 py-3 text-fg-muted">Reading the commands…</p>;
  if (history.isError) {
    return (
      <div className="px-3 pb-3">
        <ErrorNotice title="Could not read the commands" error={history.error} />
      </div>
    );
  }
  if (history.data.length === 0) return <Nothing>No Git command has run in this repository yet.</Nothing>;
  return (
    <ol aria-label="Git commands" className="min-h-0 flex-1 overflow-y-auto pb-2">
      {[...history.data].reverse().map((record: CommandRecord) => {
        const command = `git ${record.args.join(" ")}`;
        const failed: boolean = record.exitCode !== 0;
        return (
          <Entry
            key={record.sequence}
            startedAt={record.startedAt}
            end={failed ? <span className="font-semibold text-danger">{record.exitCode === null ? "stopped" : `ended with ${record.exitCode}`}</span> : null}
            duration={record.durationMs}
            trouble={failed ? record.stderr : null}
          >
            <span data-selectable title={`${record.cwd}\n${command}`} className="rg-code min-w-0 truncate">
              {command}
            </span>
            <CopyButton value={command} label="Copy the command" />
          </Entry>
        );
      })}
    </ol>
  );
}

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))} ms`;
  if (milliseconds < 60_000) return `${(milliseconds / 1000).toFixed(milliseconds < 10_000 ? 2 : 1)} s`;
  const seconds: number = Math.round(milliseconds / 1000);
  return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}
