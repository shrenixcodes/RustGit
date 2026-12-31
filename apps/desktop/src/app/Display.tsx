import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { countChanges } from "../features/changes/changeLabels";
import { cancelOperation } from "../services/network";
import { useRefs, useRepositories } from "../services/queries";
import { useRemotes } from "../services/repositoryQueries";
import type { InProgress, StatusSnapshot } from "../services/types";
import type { NetworkOperation } from "../stores/operations";
import { useUi } from "../stores/ui";
import { LOOSE_END, useWorkspace } from "../stores/workspace";
import { BranchSwitcher, branchTitle } from "./BranchSwitcher";
import { CommitMeter } from "./CommitMeter";
import { CommitSearch } from "./CommitSearch";
import { METER_WIDTH, isLarge, planDisplay, readingWidth, type DisplayPlan, type Reading } from "./displayPlan";
import { nextStepFor } from "./nextStep";
import { ProgressSquares } from "./ProgressSquares";
import { RepositorySwitcher } from "./RepositorySwitcher";
import { useVisibleOperation, useWork, type Work } from "./useWork";

const UNDER_WAY: Record<Exclude<InProgress, "none">, string> = {
  merging: "merging",
  rebasing: "rebasing",
  cherry_picking: "cherry-picking",
  reverting: "reverting",
};
const TONES: Record<Reading["tone"], string> = {
  plain: "text-screen-text",
  pull: "text-screen-pull",
  push: "text-screen-push",
  now: "text-screen-now",
  bad: "text-screen-bad",
};
/** Before it has been measured: the room in a window of the usual size. */
const USUAL_WIDTH = 694;

function useWidth(element: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState<number>(USUAL_WIDTH);
  useLayoutEffect(() => {
    const frame: HTMLElement | null = element.current;
    if (frame === null || typeof ResizeObserver === "undefined") return;
    const measure = (): void => setWidth(frame.clientWidth > 0 ? frame.clientWidth : USUAL_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(frame);
    return () => observer.disconnect();
  }, [element]);
  return width;
}

/** How the repository stands: what there is to pull and to push, or what comes before that. */
function useReadings(repositoryId: number, snapshot: StatusSnapshot): Reading[] {
  const remotes = useRemotes(repositoryId).data;
  const refs = useRefs(repositoryId).data?.refs ?? [];
  const { branch, files, inProgress } = snapshot;
  if (inProgress !== "none") {
    const conflicts: number = countChanges(files).conflicted;
    const value: string = conflicts === 0 ? "go on" : conflicts === 1 ? "1 conflict" : `${conflicts.toLocaleString("en")} conflicts`;
    return [{ label: UNDER_WAY[inProgress], value, tone: conflicts === 0 ? "now" : "bad", title: "Show how to go on", run: () => useWorkspace.getState().unfold(LOOSE_END) }];
  }
  if (branch.oid === null) return [{ label: "commits", value: "none", tone: "plain" }];
  if (branch.head === null) return [{ label: "branch", value: "none", tone: "now", title: "A commit that is made here belongs to no branch" }];
  if (remotes === undefined) return [];
  const step = nextStepFor(branch, remotes, refs);
  if (step === "publish_repository") return [{ label: "remote", value: "none", tone: "plain", title: "This repository is only on this computer" }];
  if (step === "publish_branch") return [{ label: "to push", value: "new", tone: "push", title: "This branch is only on this computer" }];
  const { ahead, behind, upstream } = branch;
  const there: string = upstream ?? "the remote";
  return [
    { label: "to pull", value: behind.toLocaleString("en"), tone: behind > 0 ? "pull" : "plain", title: `New commits in ${there}` },
    { label: "to push", value: ahead.toLocaleString("en"), tone: ahead > 0 ? "push" : "plain", title: `Commits that ${there} does not have` },
  ];
}

const FRAME = (compact: boolean): string => `rg-screen relative flex min-w-0 flex-1 overflow-hidden rounded-xl ${compact ? "h-9.5 items-center px-3.5" : "h-26 px-5 py-2.75"}`;

/** What is open, and how it stands. `missing`: its folder is not where it was. */
export function Display({ repositoryId, snapshot, missing, compact }: { repositoryId: number; snapshot: StatusSnapshot | undefined; missing: boolean; compact: boolean }) {
  const work: Work | null = useWork(repositoryId);
  return (
    <div className={FRAME(compact)}>
      {snapshot !== undefined ? (
        <State repositoryId={repositoryId} snapshot={snapshot} compact={compact} work={work} />
      ) : (
        <div className={`flex min-w-0 flex-1 ${compact ? "items-center gap-3" : "flex-col justify-between"}`}>
          <RepositorySwitcher compact={compact} />
          {missing && <span className={`text-screen-bad ${compact ? "rg-pixel" : "rg-pixel-large"}`}>not found</span>}
        </div>
      )}
    </div>
  );
}

function State({ repositoryId, snapshot, compact, work }: { repositoryId: number; snapshot: StatusSnapshot; compact: boolean; work: Work | null }) {
  const content = useRef<HTMLDivElement>(null);
  const width: number = useWidth(content);
  const readings: Reading[] = useReadings(repositoryId, snapshot);
  const searching: boolean = useUi((state) => state.searchOpen || state.search !== "");
  const operation: NetworkOperation | undefined = useVisibleOperation(repositoryId);
  const { branch } = snapshot;
  const plan: DisplayPlan = compact ? { letters: "small", meter: false } : planDisplay(width, branchTitle(branch), readings);

  return (
    <div ref={content} className={`flex min-w-0 flex-1 ${compact ? "items-center gap-4 max-[700px]:gap-2.5" : "gap-7.5"}`}>
      <div className={`flex min-w-0 flex-1 ${compact ? `items-center gap-3 max-[700px]:gap-1.5 ${searching ? "max-[760px]:hidden" : ""}` : "flex-col justify-between"}`}>
        <RepositorySwitcher compact={compact} />
        <BranchSwitcher key={repositoryId} repositoryId={repositoryId} branch={branch} letters={plan.letters} lines={compact ? 1 : 2} />
      </div>
      {searching ? (
        <CommitSearch compact={compact} />
      ) : (
        <>
          {readings.map((reading) => (
            <Value key={reading.label} reading={reading} compact={compact} />
          ))}
          {plan.meter && (
            <div style={{ width: METER_WIDTH }} className="shrink-0">
              {work === null ? <CommitMeter key={repositoryId} repositoryId={repositoryId} /> : <Progress key={operation?.operationId ?? work.label} work={work} operation={operation} />}
            </div>
          )}
        </>
      )}
      {/* Where the meter has no room, what runs is a line at the lower edge. */}
      {work !== null && (searching || !plan.meter) && (
        <div title={work.words} className="absolute inset-x-3.5 bottom-0.75">
          <ProgressSquares work={work} />
        </div>
      )}
    </div>
  );
}

function Value({ reading, compact }: { reading: Reading; compact: boolean }) {
  const { label, value, tone, title, run } = reading;
  const large: boolean = !compact && isLarge(value);
  const Arrow = label === "to pull" ? ArrowDown : label === "to push" ? ArrowUp : null;
  const content: ReactNode = compact ? (
    <>
      {/* The name of the branch comes first: in a very narrow window the colour has to do, and nothing to do is not said. */}
      {Arrow === null ? <span className="rg-print max-[760px]:sr-only">{label}</span> : <Arrow aria-label={label} strokeWidth={2} className={`size-4 shrink-0 max-[700px]:hidden ${TONES[tone]}`} />}
      <span className={`rg-pixel ${TONES[tone]}`}>{value}</span>
    </>
  ) : (
    <>
      <span className="rg-print">{label}</span>
      <span className={`flex h-14 items-center ${large ? "rg-pixel-large" : "rg-pixel"} ${TONES[tone]}`}>{value}</span>
    </>
  );
  const shape: string = `shrink-0 whitespace-nowrap ${compact ? `flex items-center gap-1.5 ${value === "0" ? "max-[700px]:hidden" : ""}` : "flex flex-col justify-between text-left"}`;
  const style = compact ? undefined : { width: Math.ceil(readingWidth(reading)) };
  if (run === undefined) {
    return (
      <div title={title} style={style} className={shape}>
        {content}
      </div>
    );
  }
  return (
    <button type="button" title={title} onClick={run} style={style} className={`${shape} rounded-md outline-offset-4 hover:bg-screen-hover hover:shadow-[0_0_0_6px_var(--rg-screen-hover)]`}>
      {content}
    </button>
  );
}

/** In the place of the meter: how far it is, in Git's own words. */
function Progress({ work, operation }: { work: Work; operation: NetworkOperation | undefined }) {
  const [stopping, setStopping] = useState<boolean>(false);
  return (
    <div className="flex h-full flex-col justify-between">
      <ProgressSquares work={work} rows={7} />
      <span className="rg-print flex items-center">
        <span title={work.words} className="rg-figures min-w-0 flex-1 truncate">
          {work.words}
        </span>
        {/* What belongs to this repository is stopped with the first key. */}
        {operation?.kind === "clone" && operation.cancellable && (
          <button
            type="button"
            aria-label={`Stop: ${operation.label}`}
            title={`Stop: ${operation.label}`}
            disabled={stopping}
            onClick={() => {
              setStopping(true);
              void cancelOperation(operation.operationId).catch(() => setStopping(false));
            }}
            className="ml-1 flex size-4.5 shrink-0 items-center justify-center rounded-sm hover:bg-screen-hover hover:text-screen-strong"
          >
            <X aria-hidden className="size-3.5" />
          </button>
        )}
      </span>
    </div>
  );
}

/** Before a repository is open. `reopening` is the name of the one that is about to be. */
export function StartDisplay({ reopening, compact }: { reopening: string | null; compact: boolean }) {
  const operation: NetworkOperation | undefined = useVisibleOperation(null);
  const work: Work | null = useWork(null);
  const none: boolean = useRepositories().data?.length === 0;
  const label: string = reopening !== null ? "opening…" : none ? "no repository yet" : "no repository open";
  return (
    <div className={FRAME(compact)}>
      <div className={`flex min-w-0 flex-1 ${compact ? "items-center gap-3" : "flex-col justify-between"}`}>
        <span className="rg-print truncate">{label}</span>
        <span className={`truncate text-screen-strong ${compact ? "rg-pixel -order-1" : "rg-pixel-large"}`}>{reopening ?? "RustGit"}</span>
      </div>
      {work !== null && !compact && (
        <div style={{ width: METER_WIDTH }} className="shrink-0">
          <Progress key={operation?.operationId ?? work.label} work={work} operation={operation} />
        </div>
      )}
      {work !== null && compact && (
        <div title={work.words} className="absolute inset-x-3.5 bottom-0.75">
          <ProgressSquares work={work} />
        </div>
      )}
    </div>
  );
}
