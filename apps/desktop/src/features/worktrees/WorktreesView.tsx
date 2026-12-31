import { useState, type FormEvent } from "react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { CopyButton } from "../../components/CopyButton";
import { ErrorNotice } from "../../components/ErrorNotice";
import { FolderField } from "../../components/FolderField";
import { Input } from "../../components/Input";
import { Field, Page, Section } from "../../components/Page";
import { PathText } from "../../components/PathText";
import { SegmentedControl, type SegmentOption } from "../../components/SegmentedControl";
import { useRefs } from "../../services/queries";
import { useWorktreeOperation, useWorktrees } from "../../services/repositoryQueries";
import type { Worktree } from "../../services/types";
import { notify } from "../../stores/notices";
import { useWorkspace } from "../../stores/workspace";
import { useRepositoryActions } from "../repositories/useRepositoryActions";

/** Linked working trees: add one on a branch, open it as a repository, remove or prune them. */
export function WorktreesView() {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  if (repositoryId === null) return <Page title="Worktrees" note="Open a repository to work in several of its branches at once." />;
  return (
    <Page title="Worktrees" note="More folders of the same repository, each with its own branch checked out. So you can work in two branches at once without switching.">
      <WorktreeList repositoryId={repositoryId} />
    </Page>
  );
}

function worktreeBranch(worktree: Worktree): string | null {
  if (worktree.bare || worktree.detached || worktree.branch === null) return null;
  return worktree.branch.replace(/^refs\/heads\//, "");
}

export function worktreeTitle(worktree: Worktree): string {
  if (worktree.bare) return "bare";
  return worktreeBranch(worktree) ?? `detached at ${worktree.head?.slice(0, 7) ?? "?"}`;
}

/** The same folder, however its path is written. */
const samePath = (a: string, b: string): boolean => {
  const plain = (path: string): string => path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return plain(a) === plain(b);
};

type BranchMode = "new" | "existing" | "detached";

const MODES: readonly SegmentOption<BranchMode>[] = [
  { value: "new", label: "New branch" },
  { value: "existing", label: "Existing branch" },
  { value: "detached", label: "Commit" },
];

const WHAT: Record<BranchMode, { label: string; placeholder: string }> = {
  new: { label: "Name of the new branch", placeholder: "feature/my-branch" },
  existing: { label: "Branch", placeholder: "feature/my-branch" },
  detached: { label: "Commit (the current one when empty)", placeholder: "commit, tag or branch" },
};

function WorktreeList({ repositoryId }: { repositoryId: number }) {
  const worktrees = useWorktrees(repositoryId);
  const operation = useWorktreeOperation(repositoryId);
  const { openFolder } = useRepositoryActions();
  const refs = useRefs(repositoryId);
  const here: string | null = useWorkspace((state) => state.activeRepositoryPath);
  const [path, setPath] = useState<string>("");
  const [mode, setMode] = useState<BranchMode>("new");
  const [branch, setBranch] = useState<string>("");
  const [removing, setRemoving] = useState<Worktree | null>(null);
  const [force, setForce] = useState<boolean>(false);
  const taken: ReadonlySet<string> = new Set(
    (worktrees.data ?? []).map(worktreeBranch).filter((branchName): branchName is string => branchName !== null),
  );
  /** Git checks a branch out in one worktree at a time. */
  const free: string[] = (refs.data?.refs ?? []).filter((entry) => entry.kind === "local" && !taken.has(entry.shortName)).map((entry) => entry.shortName);

  const add = (event: FormEvent): void => {
    event.preventDefault();
    const targetPath: string = path.trim();
    const name: string | null = branch.trim() === "" ? null : branch.trim();
    operation.mutate(
      { kind: "add", path: targetPath, branch: mode === "existing" ? name : null, newBranch: mode === "new" ? name : null, commit: mode === "detached" ? name : null },
      {
        onSuccess: () => {
          setPath("");
          setBranch("");
          notify(`Added worktree at ${targetPath}.`);
        },
      },
    );
  };

  // A new or an existing branch needs its name; a detached worktree may start at the current commit.
  const canAdd: boolean = path.trim() !== "" && (mode === "detached" || branch.trim() !== "") && !operation.isPending;
  const missing: boolean = worktrees.data?.some((worktree) => worktree.prunable !== null) === true;

  return (
    <>
      {worktrees.isPending && <p className="rg-late text-fg-muted">Reading the worktrees…</p>}
      {worktrees.isError && <ErrorNotice title="Could not read the worktrees" error={worktrees.error} />}
      {worktrees.data !== undefined && (
        <Section
          title={worktrees.data.length === 1 ? "1 worktree" : `${worktrees.data.length} worktrees`}
          action={
            missing ? (
              <Button
                variant="text"
                disabled={operation.isPending}
                title="Takes worktrees off this list whose folder is gone (git worktree prune)"
                onClick={() =>
                  operation.mutate(
                    { kind: "prune" },
                    { onSuccess: () => notify("Removed missing worktrees from the list.") },
                  )
                }
              >
                Forget missing folders
              </Button>
            ) : undefined
          }
        >
          <ul className="mt-1">
            {worktrees.data.map((worktree) => (
              <WorktreeRow
                key={worktree.path}
                worktree={worktree}
                open={here !== null && samePath(here, worktree.path)}
                busy={operation.isPending}
                onOpen={() => void openFolder(worktree.path)}
                onRemove={() => {
                  operation.reset();
                  setForce(false);
                  setRemoving(worktree);
                }}
              />
            ))}
          </ul>
        </Section>
      )}

      <Section title="Add a worktree">
        <form onSubmit={add} aria-label="Add a worktree" className="mt-1 max-w-[820px] space-y-4">
          <FolderField label="Folder" value={path} onChange={setPath} placeholder="a new or an empty folder" />
          <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
            <div>
              <p className="mb-1 text-sm text-fg-secondary">Check out</p>
              <div className="flex h-8 items-center">
                <SegmentedControl
                  label="Check out"
                  options={MODES}
                  value={mode}
                  onChange={(next) => {
                    setMode(next);
                    setBranch("");
                  }}
                />
              </div>
            </div>
            <Field label={WHAT[mode].label} className="min-w-60 flex-1">
              <Input
                value={branch}
                list={mode === "existing" ? "worktree-branches" : undefined}
                onChange={(event) => setBranch(event.target.value)}
                placeholder={WHAT[mode].placeholder}
                spellCheck={false}
              />
            </Field>
            <Button type="submit" variant="primary" disabled={!canAdd} className="h-8">
              Add worktree
            </Button>
          </div>
          <datalist id="worktree-branches">
            {free.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </form>
      </Section>

      {removing === null && operation.error !== null && <ErrorNotice title="Git did not change the worktrees" error={operation.error} />}

      {removing !== null && (
        <ConfirmDialog
          title={`Remove the worktree of ${worktreeTitle(removing)}?`}
          confirmLabel={force ? "Remove with its changes" : "Remove worktree"}
          destructive
          busy={operation.isPending}
          onCancel={() => {
            operation.reset();
            setRemoving(null);
          }}
          onConfirm={() => {
            const label: string = worktreeTitle(removing);
            operation.mutate(
              { kind: "remove", path: removing.path, force },
              {
                onSuccess: () => {
                  setRemoving(null);
                  notify(`Removed worktree ${label}.`);
                },
              },
            );
          }}
        >
          <p>This deletes the folder {removing.path} and the files in it. The branch and its commits stay in the repository.</p>
          <Checkbox checked={force} onChange={setForce} className="text-fg">
            Remove it even when it has uncommitted changes. They are lost.
          </Checkbox>
          {operation.error !== null && <ErrorNotice title="Could not remove the worktree" error={operation.error} />}
        </ConfirmDialog>
      )}
    </>
  );
}

function WorktreeRow({ worktree, open, busy, onOpen, onRemove }: { worktree: Worktree; open: boolean; busy: boolean; onOpen: () => void; onRemove: () => void }) {
  const gone: boolean = worktree.prunable !== null;
  const facts: string[] = [];
  if (open) facts.push("open now");
  if (worktree.isMain) facts.push("the main one");
  if (worktree.locked !== null) facts.push(worktree.locked === "" ? "locked" : `locked: ${worktree.locked}`);
  return (
    <li className="group/worktree -mx-3 flex min-h-12 items-center gap-1 rounded-lg px-3 transition-colors hover:bg-hover">
      <div className="min-w-0 flex-1 py-1.5">
        <p className="flex items-baseline gap-3">
          <span className="rg-row-title min-w-0 truncate">{worktreeTitle(worktree)}</span>
          {facts.length > 0 && <span className="min-w-0 truncate text-fg-muted">{facts.join(", ")}</span>}
          {gone && (
            <span title={worktree.prunable ?? undefined} className="shrink-0 text-warning">
              the folder is missing
            </span>
          )}
        </p>
        <p className="flex items-center gap-1 text-fg-muted">
          <PathText path={worktree.path} />
          <CopyButton value={worktree.path} label="Copy the path" className="opacity-0 group-hover/worktree:opacity-100 focus-visible:opacity-100" />
        </p>
      </div>
      {!open && !worktree.bare && !gone && (
        <Button variant="text" aria-label={`Open ${worktreeTitle(worktree)}`} disabled={busy} onClick={onOpen}>
          Open
        </Button>
      )}
      {!worktree.isMain && !open && (
        <Button variant="danger-text" aria-label={`Remove ${worktreeTitle(worktree)}…`} disabled={busy} onClick={onRemove}>
          Remove…
        </Button>
      )}
    </li>
  );
}
