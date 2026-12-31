import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { Button } from "../components/Button";
import { ErrorNotice } from "../components/ErrorNotice";
import { useConflictVersions, useReopenConflict, useResolveConflict } from "../services/queries";
import type { ConflictResolution, ConflictVersions, StatusSnapshot } from "../services/types";
import { notify } from "../stores/notices";
import { ConflictDeletedFile } from "./ConflictDeletedFile";
import { ConflictOpaqueFile } from "./ConflictOpaqueFile";
import { ConflictTextFile } from "./ConflictTextFile";
import { FileName } from "./diffParts";

interface ConflictResolverProps {
  repositoryId: number;
  path: string;
  status: StatusSnapshot;
  onBack: () => void;
}

export interface ConflictPartProps {
  path: string;
  versions: ConflictVersions;
  busy: boolean;
  back: ReactNode;
  problem: ReactNode;
  submit: (resolution: ConflictResolution, done: string, basedOn: string) => Promise<void>;
}

/**
 * Resolves one conflicted file: a choice at every conflict, the file that
 * comes out, and the versions it came from. The file counts as resolved only
 * when Git no longer reports the conflict. Unfinished work stays in the UI
 * store, so leaving is harmless.
 */
export function ConflictResolver({ repositoryId, path, status, onBack }: ConflictResolverProps) {
  const versions = useConflictVersions(repositoryId, path);
  const root = useRef<HTMLDivElement>(null);
  // It takes the place of the list of changes, and the keyboard goes with it.
  useEffect(() => root.current?.focus(), []);

  const resolve = useResolveConflict(repositoryId);
  const reopen = useReopenConflict(repositoryId);
  const [stillConflicted, setStillConflicted] = useState<boolean>(false);
  const submit = (resolution: ConflictResolution, done: string, basedOn: string): Promise<void> => {
    setStillConflicted(false);
    return resolve.mutateAsync({ path, basedOn, resolution }).then(
      (now: StatusSnapshot) => {
        // Trust Git, not the click: the file must have left the conflicted set.
        if (now.files.some((file) => file.path === path && file.conflicted)) {
          setStillConflicted(true);
          return;
        }
        notify(done, { action: { label: "Undo", run: () => reopen.mutate(path) } });
        onBack();
      },
      // Shown below, from the mutation itself.
      () => {},
    );
  };
  const problem: ReactNode = stillConflicted ? (
    <p role="alert" className="text-danger">
      Git still reports a conflict in {path}, so it is not resolved.
    </p>
  ) : resolve.error?.kind === "stale_diff" ? (
    <p role="alert" className="text-warning">
      The file changed on disk in the meantime, so nothing was written. Look at it again before you mark it resolved.
    </p>
  ) : (
    resolve.error !== null && <ErrorNotice title="The file is not resolved" error={resolve.error} />
  );

  const back = (
    <Button variant="text" onClick={onBack} className="-ml-2">
      <ArrowLeft aria-hidden className="size-4" /> Changes
    </Button>
  );
  const parts = { path, busy: resolve.isPending, back, problem, submit };
  const data: ConflictVersions | undefined = versions.data;
  return (
    <div
      ref={root}
      tabIndex={-1}
      className="flex h-full flex-col outline-none"
      onKeyDown={(event) => {
        // Escape goes back to the list of changes (dialogs handle their own Escape).
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}
    >
      {data === undefined ? (
        <>
          <Head path={path} back={back} />
          <div className="pr-5 pl-8">
            {versions.isError ? <ErrorNotice title="Could not read the conflict" error={versions.error} /> : <p className="rg-late py-2 text-fg-muted">Reading the conflict…</p>}
          </div>
        </>
      ) : data.oursSize === null || data.theirsSize === null ? (
        <ConflictDeletedFile {...parts} versions={data} />
      ) : data.binary || data.tooLarge ? (
        <ConflictOpaqueFile {...parts} versions={data} />
      ) : (
        <ConflictTextFile {...parts} versions={data} repositoryId={repositoryId} inProgress={status.inProgress} />
      )}
    </div>
  );
}

export function Head({ path, back, children }: { path: string; back: ReactNode; children?: ReactNode }) {
  return (
    // As high as the key that closes the page, and beside it.
    <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pt-3.5 pr-16 pb-3 pl-8">
      {back}
      <h2 className="min-w-0 flex-1 basis-40 text-lg">
        <FileName path={path} />
      </h2>
      {children}
    </header>
  );
}

export function Foot({ problem, children }: { problem: ReactNode; children: ReactNode }) {
  return (
    <footer className="shrink-0 border-t border-divider py-3 pr-5 pl-8">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">{children}</div>
      {Boolean(problem) && <div className="mt-2">{problem}</div>}
    </footer>
  );
}
