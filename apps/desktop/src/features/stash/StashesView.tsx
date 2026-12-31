import { useCallback, useMemo, useState, type FormEvent } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../../components/Button";
import { Checkbox } from "../../components/Checkbox";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { EmptyState } from "../../components/EmptyState";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Page, Section } from "../../components/Page";
import { ipc } from "../../services/ipc";
import { useRepositoryStatus } from "../../services/queries";
import { queryKeys } from "../../services/queryClient";
import { useStashDetails, useStashes, useStashOperation, type StashOutcome } from "../../services/repositoryQueries";
import type { FileStatus, IntegrationResult, StashEntry } from "../../services/types";
import { notify } from "../../stores/notices";
import { useUi } from "../../stores/ui";
import { LOOSE_END, useWorkspace } from "../../stores/workspace";
import type { ChangedFile } from "../../thread/ChangedFiles";
import { DiffPreview } from "../changes/DiffPreview";
import { formatAbsolute, formatRelative, isoTime } from "../history/time";
import { pluralizeFiles } from "../text";

/** Uncommitted changes that were put aside. */
export function StashesView() {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  if (repositoryId === null) return <Page title="Stash" note="Open a repository to put changes aside in it." />;
  return (
    <Page title="Stash" note="Puts uncommitted changes aside, so that you can work on something else and bring them back later.">
      <StashList repositoryId={repositoryId} />
    </Page>
  );
}

export function stashLabel(entry: StashEntry): string {
  return `stash@{${entry.index}}`;
}

/** What Git wrote into a stash, in words: "On main: tweak" was called "tweak" by someone, "WIP on main: 1a2b3c4 Fix x" by nobody. */
export function describeStash(message: string): { title: string; branch: string | null } {
  const own: RegExpExecArray | null = /^On ([^:]+): (.+)$/s.exec(message);
  if (own !== null) return { title: own[2] as string, branch: own[1] as string };
  const wip: RegExpExecArray | null = /^WIP on ([^:]+): [0-9a-f]{7,40} (.+)$/s.exec(message);
  if (wip !== null) return { title: `Changes on top of “${wip[2]}”`, branch: wip[1] as string };
  return { title: message, branch: null };
}

/** What became of a stash that was brought back. */
export function describeRestored({ outcome, conflicted, reason }: IntegrationResult, removed: boolean): string {
  if (outcome === "conflicts") return `The stash is back, but ${conflicted.length === 1 ? "1 file has" : `${conflicted.length} files have`} conflicts. It also stays in the list.`;
  if (!removed) return "The stashed changes are back. They also stay in the stash.";
  return reason === null ? "The stashed changes are back." : "The stashed changes are back, but what was staged is not staged again. The stash stays in the list, so that nothing is lost.";
}

const isNewFile = (file: FileStatus): boolean => file.unstaged === "untracked" && file.staged === null;

function countStashFiles(fileList: readonly FileStatus[]): { newFiles: number; known: number } {
  let newFiles = 0;
  let known = 0;
  for (const file of fileList) {
    if (isNewFile(file)) newFiles += file.untrackedCount ?? 1;
    else known += 1;
  }
  return { newFiles, known };
}

function StashList({ repositoryId }: { repositoryId: number }) {
  const stashes = useStashes(repositoryId);
  const status = useRepositoryStatus(repositoryId);
  const operation = useStashOperation(repositoryId);
  const [message, setMessage] = useState<string>("");
  const changed: readonly FileStatus[] = status.data?.files ?? [];
  const { newFiles, known } = countStashFiles(changed);
  // New files are what is forgotten most easily, so they come along unless somebody says otherwise.
  const [withNew, setWithNew] = useState<boolean>(true);
  const count: number = known + (withNew ? newFiles : 0);
  const [open, setOpen] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<StashEntry | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const create = (event: FormEvent): void => {
    event.preventDefault();
    if (count === 0 || operation.isPending) return;
    setDone(null);
    const before = { newFiles, known };
    const includeNew: boolean = withNew && newFiles > 0;
    operation.mutate(
      { kind: "create", message: message.trim() === "" ? null : message.trim(), includeUntracked: includeNew },
      {
        onSuccess: (outcome) => {
          setMessage("");
          if (outcome.kind !== "status") return;
          const after = countStashFiles(outcome.status.files);
          const stashedKnown: number = Math.max(0, before.known - after.known);
          const stashedNew: number = includeNew ? Math.max(0, before.newFiles - after.newFiles) : 0;
          const stashed: number = stashedKnown + stashedNew || (includeNew ? before.known + before.newFiles : before.known);
          const leftNew: number = after.newFiles;
          setDone(
            `Stashed ${pluralizeFiles(stashed)}.${!includeNew && leftNew > 0 ? ` ${pluralizeFiles(leftNew, "new file")} stayed where ${leftNew === 1 ? "it is" : "they are"}.` : ""}`,
          );
        },
      },
    );
  };

  /** Back to the changes: that is where one goes on with them. */
  const restore = (entry: StashEntry, remove: boolean): void => {
    setDone(null);
    operation.mutate(
      { kind: "apply", oid: entry.oid, pop: remove, label: stashLabel(entry) },
      {
        onSuccess: (outcome: StashOutcome) => {
          if (outcome.kind !== "integration") return;
          useUi.getState().setSheet(null);
          useWorkspace.getState().unfold(LOOSE_END);
          const { outcome: end, reason } = outcome.result;
          notify(describeRestored(outcome.result, remove), { tone: end === "conflicts" || (remove && reason !== null) ? "attention" : "done" });
        },
      },
    );
  };

  return (
    <>
      <form onSubmit={create} aria-label="Stash changes">
        <div className="flex max-w-[720px] gap-2">
          <Input value={message} onChange={(event) => setMessage(event.target.value)} aria-label="Name of the stash" placeholder="What are these changes? (optional)" className="flex-1" />
          <Button type="submit" variant="primary" disabled={count === 0 || operation.isPending} className="h-8">
            {count === 0 ? "Stash changes" : `Stash ${pluralizeFiles(count)}`}
          </Button>
        </div>
        <div className="mt-2 flex min-h-7 items-center gap-4 text-fg-muted">
          {newFiles > 0 && (
            <Checkbox checked={withNew} onChange={setWithNew} className="text-fg-secondary">
              Include {pluralizeFiles(newFiles, "new file")}
            </Checkbox>
          )}
          {status.isSuccess && count === 0 && <span>{newFiles > 0 ? "Only new files are left, and they are not included." : "Nothing to stash: everything is committed."}</span>}
          <span role="status" className="text-success">
            {done}
          </span>
        </div>
      </form>

      {operation.error !== null && <ErrorNotice title="Git did not change the stash" error={operation.error} />}
      {stashes.isPending && <p className="rg-late text-fg-muted">Reading the stash…</p>}
      {stashes.isError && <ErrorNotice title="Could not read the stash" error={stashes.error} />}
      {stashes.data?.length === 0 && <EmptyState title="Nothing is put aside" description="Stashed changes wait here until you bring them back, on this branch or on another one." className="px-0" />}

      {stashes.data !== undefined && stashes.data.length > 0 && (
        <Section title={stashes.data.length === 1 ? "1 stash" : `${stashes.data.length} stashes`}>
          <ul className="-mx-3 mt-1">
            {stashes.data.map((entry) => (
              <Entry
                key={entry.oid}
                repositoryId={repositoryId}
                entry={entry}
                open={open === entry.oid}
                busy={operation.isPending}
                onToggle={() => setOpen(open === entry.oid ? null : entry.oid)}
                onRestore={(remove) => restore(entry, remove)}
                onDelete={() => setDeleting(entry)}
              />
            ))}
          </ul>
        </Section>
      )}

      {deleting !== null && (
        <ConfirmDialog
          title="Delete this stash?"
          confirmLabel="Delete stash"
          destructive
          busy={operation.isPending}
          onCancel={() => setDeleting(null)}
          onConfirm={() => operation.mutate({ kind: "drop", oid: deleting.oid, label: stashLabel(deleting) }, { onSettled: () => setDeleting(null) })}
        >
          <p>“{describeStash(deleting.message).title}” is not brought back anywhere, and RustGit cannot restore it afterwards.</p>
        </ConfirmDialog>
      )}
    </>
  );
}

interface EntryProps {
  repositoryId: number;
  entry: StashEntry;
  open: boolean;
  busy: boolean;
  onToggle: () => void;
  onRestore: (remove: boolean) => void;
  onDelete: () => void;
}

function Entry({ repositoryId, entry, open, busy, onToggle, onRestore, onDelete }: EntryProps) {
  const { title, branch } = describeStash(entry.message);
  return (
    <li>
      <div className="group/entry flex items-center rounded-lg pr-2 transition-colors hover:bg-hover">
        <button type="button" aria-expanded={open} title={`${stashLabel(entry)}: ${entry.message}`} onClick={onToggle} className="flex h-10 min-w-0 flex-1 items-center gap-3 rounded-lg pl-3 text-left">
          <ChevronDown aria-hidden className={`size-4 shrink-0 text-fg-muted transition-transform ${open ? "rotate-180" : ""}`} />
          <span className="rg-row-title min-w-0 truncate">{title}</span>
          {branch !== null && <span className="max-w-48 shrink-0 truncate text-fg-muted">on {branch}</span>}
        </button>
        <time dateTime={isoTime(entry.createdAt)} title={formatAbsolute(entry.createdAt)} className="rg-figures shrink-0 px-3 text-fg-muted">
          {formatRelative(entry.createdAt)}
        </time>
        <Button variant="text" disabled={busy} title="Brings the changes back and takes them off this list (git stash pop)" onClick={() => onRestore(true)}>
          Restore
        </Button>
        <Button variant="text" disabled={busy} title="Brings the changes back and keeps them here as well (git stash apply)" onClick={() => onRestore(false)}>
          Apply
        </Button>
        <Button variant="danger-text" disabled={busy} title="Throws the changes away (git stash drop)" onClick={onDelete}>
          Delete…
        </Button>
      </div>
      {open && (
        <div className="rg-fade-anim pt-1 pb-6">
          <StashFiles repositoryId={repositoryId} oid={entry.oid} />
        </div>
      )}
    </li>
  );
}

function StashFiles({ repositoryId, oid }: { repositoryId: number; oid: string }) {
  const details = useStashDetails(repositoryId, oid);
  const files: readonly ChangedFile[] = useMemo(
    () =>
      (details.data?.files ?? []).map((file) => ({
        path: file.path,
        originalPath: file.originalPath ?? null,
        kind: file.untracked ? "untracked" : file.kind,
      })),
    [details.data],
  );
  const diffQuery = useCallback(
    (file: ChangedFile) => ({
      queryKey: [...queryKeys.stashContent(repositoryId, oid), "diff", file.path, 3],
      queryFn: () => ipc.stashFileDiff(repositoryId, oid, file.path, 3),
      staleTime: Infinity,
      gcTime: 60_000,
    }),
    [repositoryId, oid],
  );
  if (details.isPending) return <p className="rg-late px-3 text-fg-muted">Reading the stash…</p>;
  if (details.isError) return <ErrorNotice title="Could not read the stash" error={details.error} />;
  return <DiffPreview files={files} diffQuery={diffQuery} edgeClassName="-mr-13 -ml-5" />;
}
