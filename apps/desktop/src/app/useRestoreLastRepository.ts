import { useEffect, useRef, useState } from "react";
import { useRepositoryActions } from "../features/repositories/useRepositoryActions";
import { splitPath } from "../services/folders";
import { useRepositories } from "../services/queries";
import type { RepositoryEntry } from "../services/types";
import { lastActiveRepositoryPath, useWorkspace } from "../stores/workspace";

/**
 * Reopens the repository that was active last time. It is matched by path in
 * the current registry and opened through the backend, so a repository that
 * was removed, moved or deleted is never shown as if it were available.
 * Returns its name for as long as that takes: until then the list of all
 * repositories would only flash up.
 */
export function useRestoreLastRepository(): string | null {
  const repositories = useRepositories();
  const { open } = useRepositoryActions();
  const attempted = useRef<boolean>(false);
  const [reopening, setReopening] = useState<string | null>(() => {
    const path: string | null = lastActiveRepositoryPath();
    return path === null || useWorkspace.getState().activeRepositoryId !== null ? null : splitPath(path).name;
  });

  useEffect(() => {
    if (attempted.current || repositories.isPending) return;
    attempted.current = true;
    const done = (): void => setReopening(null);
    const path: string | null = lastActiveRepositoryPath();
    const nothingOpen: boolean = useWorkspace.getState().activeRepositoryId === null;
    const entry: RepositoryEntry | undefined = nothingOpen ? repositories.data?.find((candidate) => candidate.path === path) : undefined;
    // Not registered any more (removed, or a different data directory): nothing to reopen.
    if (entry === undefined) done();
    else void open(entry.id, `Could not reopen ${entry.name}`).finally(done);
  }, [repositories.isPending, repositories.data, open]);
  return reopening;
}
