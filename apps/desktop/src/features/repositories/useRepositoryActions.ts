import { useQueryClient } from "@tanstack/react-query";
import { ignoreRejection } from "../../services/events";
import { toIpcError } from "../../services/ipc";
import { pickFolder } from "../../services/folders";
import { queryKeys, useAddRepository, useOpenRepository, useRemoveRepository, useRepositories, useSetRepositoryPinned } from "../../services/queries";
import type { RepositoryEntry } from "../../services/types";
import { notify } from "../../stores/notices";
import { useUi, type OpenFailure } from "../../stores/ui";
import { useWorkspace } from "../../stores/workspace";

/** Grows with every repository somebody asks for: the answer to an earlier question must not replace a later one. */
let asked = 0;

export interface RepositoryActions {
  /** Opens one of the list. What keeps it from opening is shown there. */
  open: (repositoryId: number, failure?: string) => Promise<void>;
  /** Opens a folder, after asking for it when it is not given, and puts it into the list. */
  openFolder: (path?: string) => Promise<void>;
  /** Lets someone show where a repository of the list is now. */
  locate: (entry: RepositoryEntry) => Promise<void>;
  /** Takes it out of the list; its files stay, unless they are `gone` already. */
  remove: (entry: RepositoryEntry, gone?: boolean) => Promise<void>;
  setPinned: (entry: RepositoryEntry, pinned: boolean) => void;
}

/** Everything that changes which repository is open or in the list, in one place for every view that offers it. */
export function useRepositoryActions(): RepositoryActions {
  const client = useQueryClient();
  const repositories = useRepositories();
  const openRepository = useOpenRepository();
  const addRepository = useAddRepository();
  const removeRepository = useRemoveRepository();
  const pin = useSetRepositoryPinned();

  const activate = (entry: RepositoryEntry): void => {
    useWorkspace.getState().openRepository(entry.id, entry.path);
    useUi.setState({ sheet: null, openFailure: null });
  };
  const nameOf = (id: number): string => repositories.data?.find((entry) => entry.id === id)?.name ?? "the repository";
  /** The list explains it; with a repository open, the list is a page. */
  const explain = (which: Pick<OpenFailure, "repositoryId" | "path">, title: string, error: unknown): void => {
    const { setOpenFailure, setSheet } = useUi.getState();
    if (useWorkspace.getState().activeRepositoryId !== null) setSheet("repositories");
    setOpenFailure({ ...which, title, error: toIpcError(error) });
  };

  const open = async (repositoryId: number, failure: string = `Could not open ${nameOf(repositoryId)}`): Promise<void> => {
    const mine: number = ++asked;
    useUi.getState().setOpenFailure(null);
    try {
      const entry: RepositoryEntry = await openRepository.mutateAsync(repositoryId);
      if (mine === asked) activate(entry);
    } catch (error: unknown) {
      if (mine === asked) explain({ repositoryId, path: null }, failure, error);
    }
  };

  const add = async (path: string): Promise<RepositoryEntry | null> => {
    const mine: number = ++asked;
    useUi.getState().setOpenFailure(null);
    try {
      const entry: RepositoryEntry = await addRepository.mutateAsync(path);
      if (mine === asked) activate(entry);
      return entry;
    } catch (error: unknown) {
      if (mine === asked) explain({ repositoryId: null, path }, `Could not open ${path}`, error);
      return null;
    }
  };

  /** The next repository in the list can get the same id, and must not show anything of this one. */
  const forget = async (id: number): Promise<void> => {
    await removeRepository.mutateAsync(id);
    const { activeRepositoryId, closeRepository } = useWorkspace.getState();
    if (activeRepositoryId === id) closeRepository();
    client.removeQueries({ queryKey: queryKeys.repository(id) });
    useUi.getState().forgetDrafts(id);
  };

  const remove = async (entry: RepositoryEntry, gone: boolean = false): Promise<void> => {
    const { openFailure, setOpenFailure } = useUi.getState();
    try {
      await forget(entry.id);
      if (openFailure?.repositoryId === entry.id) return setOpenFailure(null);
      if (gone) return notify(`${entry.name} is off the list.`);
      notify(`${entry.name} is off the list. Its files are still in ${entry.path}.`, {
        action: {
          label: "Undo",
          run: () =>
            void addRepository
              .mutateAsync(entry.path)
              .then((restored) => {
                if (entry.pinned) pin.mutate({ id: restored.id, pinned: true });
              })
              .catch(ignoreRejection),
        },
      });
    } catch (error: unknown) {
      explain({ repositoryId: entry.id, path: null }, `Could not take ${entry.name} out of the list`, error);
    }
  };

  return {
    open,
    openFolder: async (path) => {
      const chosen: string | null = path ?? (await pickFolder("Open a folder that is a Git repository"));
      if (chosen !== null) await add(chosen);
    },
    locate: async (entry) => {
      const chosen: string | null = await pickFolder(`Where is ${entry.name} now?`);
      if (chosen === null) return;
      const found: RepositoryEntry | null = await add(chosen);
      // The old place is of no use any more, but only once the new one is in the list.
      if (found !== null && found.id !== entry.id) {
        if (entry.pinned) pin.mutate({ id: found.id, pinned: true });
        await forget(entry.id).catch(ignoreRejection);
      }
    },
    remove,
    setPinned: (entry, pinned) => pin.mutate({ id: entry.id, pinned }, { onError: () => notify(`Could not ${pinned ? "pin" : "unpin"} ${entry.name}.`, { tone: "attention" }) }),
  };
}
