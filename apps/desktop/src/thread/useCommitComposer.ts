import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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

  const draftRef = useRef<CommitDraft>(draft);
  draftRef.current = draft;
  // Incremented on user draft edits so an in-flight commit never overwrites feedback after the user keeps typing.
  const draftRev = useRef<number>(0);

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

  useEffect(() => {
    if (refused && reason === null) setRefused(false);
  }, [refused, reason]);

  const latestRef = useRef({ amendable, head, amending, busy, canCommit, hasSummary, hasContent, identityMissing, ctxDefined: ctx !== undefined, conflicted: counts.conflicted, fileCount: status.files.length, mutation, staging });
  latestRef.current = { amendable, head, amending, busy, canCommit, hasSummary, hasContent, identityMissing, ctxDefined: ctx !== undefined, conflicted: counts.conflicted, fileCount: status.files.length, mutation, staging };

  const update = useCallback(
    (patch: Partial<CommitDraft>): void => {
      draftRev.current += 1;
      setDone(null);
      setRefused(false);
      if (latestRef.current.mutation.error !== null) latestRef.current.mutation.reset();
      updateDraft(repositoryId, patch);
    },
    [repositoryId, updateDraft],
  );

  const toggleAmend = useCallback(
    (amend: boolean): void => {
      const cur = latestRef.current;
      const currentDraft: CommitDraft = draftRef.current;
      if (!amend) {
        update({ amend: null, before: null, ...(currentDraft.before ?? {}) });
      } else if (cur.amendable && cur.head !== null) {
        const own = { summary: currentDraft.summary, description: currentDraft.description };
        const empty: boolean = own.summary.trim() === "" && own.description.trim() === "";
        update({ amend: cur.head.oid, before: own, ...(empty ? splitMessage(cur.head.message) : {}) });
      }
    },
    [update],
  );

  const commit = useCallback((): void => {
    const sent: CommitDraft = draftRef.current;
    const rev: number = draftRev.current;
    const { amending: isAmending, mutation: currentMutation } = latestRef.current;
    currentMutation.mutate(
      { message: composeMessage(sent.summary, sent.description), amend: isAmending, sent },
      {
        onSuccess: (result) => {
          if (draftRev.current === rev) setDone(result);
        },
      },
    );
  }, []);

  const submit = useCallback((): void => {
    const cur = latestRef.current;
    if (cur.busy) return;
    if (cur.canCommit) commit();
    else if (cur.hasSummary && !cur.hasContent && !cur.identityMissing && cur.ctxDefined && cur.conflicted === 0 && cur.fileCount > 0) setAsked(true);
    else setRefused(true);
  }, [commit]);

  const answerStageAll = useCallback(
    (yes: boolean): void => {
      if (!yes) setAsked(false);
      else latestRef.current.staging.mutate({ kind: "stage_all" }, { onSuccess: commit, onSettled: () => setAsked(false) });
    },
    [commit],
  );

  return useMemo(
    () => ({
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
    }),
    [draft, update, amending, amendable, toggleAmend, submit, canCommit, reason, refused, asked, status.files.length, answerStageAll, busy, context, totals, mutation, done, stagedFiles, merging, identityMissing],
  );
}
