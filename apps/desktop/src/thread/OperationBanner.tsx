import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../components/Button";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { ErrorNotice } from "../components/ErrorNotice";
import { Menu } from "../components/Menu";
import { reportIntegration } from "../features/branches/outcome";
import { countChanges } from "../features/changes/changeLabels";
import { useBranchOperation, useReopenConflict } from "../services/queries";
import type { InProgress, StatusSnapshot } from "../services/types";
import { notify } from "../stores/notices";
import { LOOSE_END, useWorkspace } from "../stores/workspace";

const OPERATION_NAMES: Record<Exclude<InProgress, "none">, string> = {
  merging: "merge",
  rebasing: "rebase",
  cherry_picking: "cherry-pick",
  reverting: "revert",
};

/**
 * Shown above everything while Git is in the middle of a merge, rebase,
 * cherry-pick or revert: what is left to do, and the ways out.
 */
export function OperationBanner({ repositoryId, status }: { repositoryId: number; status: StatusSnapshot }) {
  const operation = useBranchOperation(repositoryId);
  const reopen = useReopenConflict(repositoryId);
  const reviewing: boolean = useWorkspace((state) => state.unfolded === LOOSE_END);
  const [asking, setAsking] = useState<"skip" | "abort" | null>(null);
  if (status.inProgress === "none") return null;

  const name: string = OPERATION_NAMES[status.inProgress];
  const conflicts: number = countChanges(status.files).conflicted;
  const resolved: readonly string[] = status.resolved ?? [];
  const merging: boolean = status.inProgress === "merging";
  // Git does not make a commit without a change.
  const empty: boolean =
    (status.inProgress === "cherry_picking" || status.inProgress === "reverting" || status.inProgress === "rebasing") &&
    conflicts === 0 &&
    status.files.every((file) => file.staged === null);
  const hasUnstaged: boolean = status.files.some((file) => file.unstaged !== null);
  const run = (kind: "continue" | "skip"): void =>
    operation.mutate(
      { kind },
      {
        onSuccess: (outcome) => outcome.kind === "integration" && reportIntegration({ kind, operation: name }, outcome.result, status.branch.head),
        onSettled: () => setAsking(null),
      },
    );
  const text: string =
    conflicts > 0
      ? `${conflicts === 1 ? "1 file has" : `${conflicts} files have`} conflicts. Resolve ${conflicts === 1 ? "it" : "them"}, then continue.`
      : empty
        ? status.files.length === 0
          ? "Nothing is left of this commit: everything in it is already here."
          : "Nothing is staged for this commit. Stage what belongs to it, or skip it."
        : merging
          ? "No conflicts are left. Continue with Git's message, or write your own and commit."
          : "Nothing stands in the way. Continue when you are ready.";

  return (
    <div role="region" aria-label={`${name} in progress`} className="shrink-0 p-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-fill py-1.5 pr-1.5 pl-4">
        <p className="min-w-0 flex-1 basis-80 py-1">
          <strong className="font-bold">A {name} is under way.</strong> <span className="text-fg-secondary">{text}</span>
        </p>
        <div className="ml-auto flex flex-wrap items-center gap-1">
          {resolved.length > 0 && (
            <Menu
              label="Resolved files"
              align="end"
              disabled={reopen.isPending}
              items={resolved.map((path, index) => ({
                id: path,
                label: path,
                run: () => reopen.mutate(path),
                ...(index === 0 && { group: "Open the conflict again" }),
              }))}
              trigger={
                <>
                  <span className="rg-figures">{resolved.length.toLocaleString("en")} resolved</span>
                  <ChevronDown aria-hidden className="size-3.5" />
                </>
              }
              className="rg-control inline-flex items-center gap-1 rounded-lg px-2.5 text-fg-secondary transition hover:bg-fill hover:text-fg"
            />
          )}
          <Button variant="danger-text" disabled={operation.isPending} onClick={() => setAsking("abort")}>
            Abort…
          </Button>
          {!merging && !empty && (
            <Button variant="text" disabled={operation.isPending} onClick={() => setAsking("skip")}>
              Skip this commit…
            </Button>
          )}
          {conflicts > 0 ? (
            !reviewing && (
              <Button variant="primary" onClick={() => useWorkspace.getState().unfold(LOOSE_END)} className="ml-1">
                Show conflicts
              </Button>
            )
          ) : (
            <Button variant="primary" disabled={operation.isPending} onClick={() => (empty ? (hasUnstaged ? setAsking("skip") : run("skip")) : run("continue"))} className="ml-1">
              {empty ? "Skip this commit" : `Continue the ${name}`}
            </Button>
          )}
        </div>
      </div>
      {operation.error !== null && (
        <div className="mt-2">
          <ErrorNotice title={`Git did not continue the ${name}`} error={operation.error} />
        </div>
      )}
      {asking === "skip" && (
        <ConfirmDialog title="Skip this commit?" confirmLabel="Skip commit" destructive busy={operation.isPending} onCancel={() => setAsking(null)} onConfirm={() => run("skip")}>
          <p>
            Git leaves this commit out of the {name} and goes on with the next one. What you did to resolve it so far is lost.
            {hasUnstaged ? " Unstaged changes are present in your working tree." : ""}
          </p>
        </ConfirmDialog>
      )}
      {asking === "abort" && (
        <ConfirmDialog
          title={`Abort the ${name}?`}
          confirmLabel={`Abort the ${name}`}
          destructive
          busy={operation.isPending}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            operation.mutate(
              { kind: "abort" },
              { onSuccess: () => notify(`The ${name} is off. Everything is as it was before.`), onSettled: () => setAsking(null) },
            )
          }
        >
          <p>Branch and files go back to how they were before the {name}. What you did to resolve conflicts is lost.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
