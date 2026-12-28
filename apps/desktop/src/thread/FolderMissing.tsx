import { useQueryClient } from "@tanstack/react-query";
import { Button } from "../components/Button";
import { PathText } from "../components/PathText";
import { useRepositoryActions } from "../features/repositories/useRepositoryActions";
import { ipc } from "../services/ipc";
import { queryKeys, useRepositories } from "../services/queries";
import type { RepositoryEntry } from "../services/types";

/**
 * The repository is open, but its folder has gone. All that was read before
 * is about something that is not there, so this takes its place. `busy` while
 * it is looked for again; asking for the status here would start that anew.
 */
export function FolderMissing({ repositoryId, busy }: { repositoryId: number; busy: boolean }) {
  const client = useQueryClient();
  const repositories = useRepositories();
  const { locate, remove } = useRepositoryActions();
  const entry: RepositoryEntry | undefined = repositories.data?.find((candidate) => candidate.id === repositoryId);

  const again = (): void => {
    // Nobody watches a folder any more that was gone in between.
    void ipc.watchRepository(repositoryId).catch(() => {});
    void client.invalidateQueries({ queryKey: queryKeys.repository(repositoryId) });
  };
  return (
    <div role="alert" className="max-w-[760px] px-12 pt-12">
      <h1 className="rg-headline">The folder is not there</h1>
      {entry !== undefined && <PathText path={entry.path} className="mt-1 block text-fg-secondary" />}
      <p className="mt-3 max-w-[60ch] text-fg-secondary">It was moved, renamed or deleted, or it is on a drive that is not connected.</p>
      <div className="mt-5 flex flex-wrap gap-2">
        {entry !== undefined && (
          <Button variant="primary" onClick={() => void locate(entry).then(again)}>
            Locate…
          </Button>
        )}
        <Button onClick={again} disabled={busy}>
          Try again
        </Button>
        {entry !== undefined && <Button onClick={() => void remove(entry, true)}>Remove from list</Button>}
      </div>
    </div>
  );
}
