import { useEffect, useState } from "react";
import { useActivity, type OperationRecord } from "../stores/activity";
import { describeProgress, runningOperations, useOperations, type NetworkOperation } from "../stores/operations";

/** The operation someone is waiting for: one of this repository, or a clone. */
export function useVisibleOperation(repositoryId: number | null): NetworkOperation | undefined {
  const operations = useOperations((state) => state.operations);
  return runningOperations(operations, null).find((operation) => !operation.background && (operation.repositoryId === repositoryId || operation.kind === "clone"));
}

/** When the remotes of this repository were last asked for something new, in ms; null before the first time. */
export function useLastFetch(repositoryId: number): number | null {
  return useOperations((state) =>
    Object.values(state.operations).reduce<number | null>((latest, { repositoryId: of, kind, outcome, finishedAt }) => (of === repositoryId && kind === "fetch" && outcome === "succeeded" && finishedAt !== null ? Math.max(latest ?? 0, finishedAt) : latest), null),
  );
}

/** What takes less than this is not worth a word. */
const WORTH_SAYING_MS = 400;

/** Something Git does in this repository that takes longer than a moment, such as staging many files. */
function useSlowOperation(repositoryId: number | null): OperationRecord | null {
  const running: OperationRecord | undefined = useActivity((state) => state.operations.find((record) => record.outcome === "running" && !record.background && record.repositoryId === repositoryId));
  const id: number | null = running?.id ?? null;
  const [slow, setSlow] = useState<number | null>(null);
  useEffect(() => {
    if (id === null) return;
    const timer: number = window.setTimeout(() => setSlow(id), WORTH_SAYING_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  return running !== undefined && slow === id ? running : null;
}

/** What the display tells while Git is at work. */
export interface Work {
  label: string;
  /** Git's own words and counts. */
  words: string;
  phase: string | null;
  progress: NetworkOperation["progress"];
}

export function useWork(repositoryId: number | null): Work | null {
  const operation: NetworkOperation | undefined = useVisibleOperation(repositoryId);
  const local: OperationRecord | null = useSlowOperation(repositoryId);
  if (operation !== undefined) {
    const { label, phase, progress } = operation;
    return { label, phase, progress, words: operation.kind === "clone" ? `${label}: ${describeProgress(operation)}` : describeProgress(operation) };
  }
  return local === null ? null : { label: local.label, phase: null, progress: null, words: `${local.label}…` };
}
