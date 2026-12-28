import { useEffect, useState } from "react";
import type { UseMutationResult, UseQueryResult } from "@tanstack/react-query";
import type { IpcError } from "../services/ipc";
import { useCommitContext, useCreateCommit, useStaging, useTotals, type CommitRequest } from "../services/queries";
import type { ChangeTotals, CommitContext, CommitResult, StatusSnapshot } from "../services/types";
import { EMPTY_DRAFT, useUi, type CommitDraft } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { countChanges } from "../features/changes/changeLabels";

/** Summary length after which Git tooling usually truncates; guidance only. */
export const SUMMARY_GUIDE = 72;

export function composeMessage(summary: string, description: string): string {
  const body: string = description.trim();
  return body === "" ? summary.trim() : `${summary.trim()}\n\n${body}`;
}

export function splitMessage(message: string): { summary: string; description: string } {
  const [summary = "", ...rest] = message.replace(/\s+$/, "").split("\n");
  return { summary, description: rest.join("\n").replace(/^\n+/, "") };
}

/** Git refuses to amend in the middle of a merge or a cherry-pick, and without a commit there is nothing to amend. */
export function canAmend({ branch, inProgress }: StatusSnapshot): boolean {
  return branch.oid !== null && inProgress !== "merging" && inProgress !== "cherry_picking";
}

export interface CommitComposer {
  draft: CommitDraft;
  update: (patch: Partial<Pick<CommitDraft, "summary" | "description">>) => void;
  /** True when the draft replaces the commit that is checked out now. */
  amending: boolean;
  amendable: boolean;
  toggleAmend: (amend: boolean) => void;
  /** Commits, asks whether to stage everything, or says what is missing. */
  submit: () => void;
  canCommit: boolean;
  /** Why committing is not possible yet, in plain words. */
  reason: string | null;
  /** True after an attempt that `reason` prevented, until something changes. */
  refused: boolean;
  /** Files that would be staged by "Stage all and commit", while that is being asked. */
  stageAllAsked: number | null;
  answerStageAll: (yes: boolean) => void;
  busy: boolean;
  context: UseQueryResult<CommitContext, IpcError>;
  totals: UseQueryResult<ChangeTotals, IpcError>;
  mutation: UseMutationResult<CommitResult, IpcError, CommitRequest>;
  /** The last commit made from this composer, until the draft changes again. */
  done: CommitResult | null;
  stagedFiles: number;
  merging: boolean;
  identityMissing: boolean;
}

/** State and rules of the next commit for a repository. Shared by its row and the changes unfolded below it. */
export function useCommitComposer(repositoryId: number, status: StatusSnapshot): CommitComposer {
  const totals = useTotals(repositoryId, "staged");
  const context = useCommitContext(repositoryId);
  const mutation = useCreateCommit(repositoryId);
  const staging = useStaging(repositoryId);
  const path: string | null = useWorkspace((state) => (state.activeRepositoryId === repositoryId ? state.activeRepositoryPath : null));
  const loadDraft = useUi((state) => state.loadCommitDraft);
  useEffect(() => {
    if (path !== null) loadDraft(repositoryId, path);
  }, [repositoryId, path, loadDraft]);
  const draft: CommitDraft = useUi((state) => state.commitDrafts[repositoryId] ?? EMPTY_DRAFT);
  const updateDraft = useUi((state) => state.updateCommitDraft);
  const [done, setDone] = useState<CommitResult | null>(null);
  const [refused, setRefused] = useState<boolean>(false);
  const [asked, setAsked] = useState<boolean>(false);

  const ctx: CommitContext | undefined = context.data;
  const counts = countChanges(status.files);
  const stagedFiles: number = counts.staged;
  const merging: boolean = status.inProgress === "merging";
  const identityMissing: boolean = ctx !== undefined && (ctx.authorName === null || ctx.authorEmail === null);
  const head = ctx?.head ?? null;
  const amendable: boolean = canAmend(status);
  // Ticked for another commit than the one checked out now: that commit is not to be replaced any more.
  const amending: boolean = amendable && head !== null && draft.amend === head.oid;
  const hasContent: boolean = stagedFiles > 0 || amending || merging;
  const hasSummary: boolean = draft.summary.trim() !== "";
  const busy: boolean = mutation.isPending || staging.isPending;
  const canCommit: boolean = hasSummary && hasContent && ctx !== undefined && !identityMissing && !busy;

  const update = (patch: Partial<CommitDraft>): void => {
    setDone(null);
    setRefused(false);
    if (mutation.error !== null) mutation.reset();
    updateDraft(repositoryId, patch);
  };

  const toggleAmend = (amend: boolean): void => {
    if (!amend) {
      update({ amend: null, before: null, ...(draft.before ?? {}) });
    } else if (amendable && head !== null) {
      const own = { summary: draft.summary, description: draft.description };
      const empty: boolean = own.summary.trim() === "" && own.description.trim() === "";
      update({ amend: head.oid, before: own, ...(empty ? splitMessage(head.message) : {}) });
    }
  };

  const commit = (): void => {
    const sent: CommitDraft = draft;
    mutation.mutate({ message: composeMessage(sent.summary, sent.description), amend: amending, sent }, { onSuccess: setDone });
  };

  const submit = (): void => {
    if (busy) return;
    if (canCommit) commit();
    else if (hasSummary && !hasContent && !identityMissing && ctx !== undefined && counts.conflicted === 0 && status.files.length > 0) setAsked(true);
    else setRefused(true);
  };

  const answerStageAll = (yes: boolean): void => {
    if (!yes) setAsked(false);
    else staging.mutate({ kind: "stage_all" }, { onSuccess: commit, onSettled: () => setAsked(false) });
  };

  const reason: string | null = identityMissing
    ? "Set your name and email in Git first."
    : counts.conflicted > 0
      ? "Resolve the conflicts first."
      : !hasContent
        ? status.files.length === 0
          ? "There is nothing to commit."
          : "Nothing is staged yet."
        : !hasSummary
          ? "Write what you changed."
          : null;

  return {
    draft,
    update,
    amending,
    amendable,
    toggleAmend,
    submit,
    canCommit,
    reason,
    refused: refused && reason !== null,
    stageAllAsked: asked ? status.files.length : null,
    answerStageAll,
    busy,
    context,
    totals,
    mutation,
    done,
    stagedFiles,
    merging,
    identityMissing,
  };
}
