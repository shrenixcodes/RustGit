import { useMemo, useRef } from "react";
import { useQueries } from "@tanstack/react-query";
import { ipc } from "../services/ipc";
import { queryKeys, useFileDiffs, type DiffRequest } from "../services/queries";
import type { FileDiff, FileStatus, UntrackedDirectory } from "../services/types";
import { isNewFolder, sidesOf, type FileDiffs, type FolderContents } from "./reviewRows";

interface ReviewDiffs {
  diffs: ReadonlyMap<string, FileDiffs>;
  folders: ReadonlyMap<string, FolderContents>;
  /** One entry per side that is shown; it changes when that side is read again. */
  versions: string;
}

/** Reads the diffs of the open files and what is in the open folders. */
export function useReviewDiffs(repositoryId: number, files: readonly FileStatus[], open: ReadonlySet<string>, ignoreWhitespace: boolean): ReviewDiffs {
  const openFolders: FileStatus[] = useMemo(() => files.filter((file) => isNewFolder(file) && open.has(file.path)), [files, open]);
  const listings = useQueries({
    queries: openFolders.map((folder) => ({
      queryKey: queryKeys.untrackedDir(repositoryId, folder.path),
      queryFn: () => ipc.listUntrackedDir(repositoryId, folder.path),
      staleTime: 5_000,
      gcTime: 60_000,
    })),
  });
  const listingsKey: string = listings.map((listing) => `${listing.status} ${listing.dataUpdatedAt}`).join(",");
  const folders = useMemo(() => {
    const map: Map<string, FolderContents> = new Map();
    openFolders.forEach((folder, index) => {
      const listing = listings[index];
      const data: UntrackedDirectory | undefined = listing?.data;
      map.set(folder.path, {
        files: (data?.files ?? []).map((path) => ({ path, originalPath: null, staged: null, unstaged: "untracked", conflicted: false })),
        truncated: data?.truncated ?? false,
        loading: data === undefined && listing?.isError !== true,
        error: data === undefined && listing?.isError === true ? listing.error.message : null,
      });
    });
    return map;
    // The array of results is a new one on every render; the key says when something in it changed.
  }, [openFolders, listingsKey]);

  const requests: DiffRequest[] = useMemo(
    () =>
      files
        .filter((file) => open.has(file.path))
        .flatMap((file) => (isNewFolder(file) ? (folders.get(file.path)?.files ?? []).filter((child) => open.has(child.path)) : [file]))
        .map((file) => ({ path: file.path, originalPath: file.originalPath, sides: sidesOf(file) })),
    [files, open, folders],
  );
  const results = useFileDiffs(repositoryId, requests, ignoreWhitespace);
  const resultsKey: string = results.map((result) => `${result.status} ${result.fetchStatus} ${result.dataUpdatedAt}`).join(",");

  // The last complete diffs of each file. They stay while a side is read again, so staging a hunk swaps
  // both sides in one step: the file is never empty, and the hunk is never in both sections.
  const complete = useRef<Map<string, FileDiff[]>>(new Map());
  const diffs = useMemo(() => {
    const map: Map<string, FileDiffs> = new Map();
    // Requests are flattened per side, in order.
    let cursor = 0;
    for (const { path, sides } of requests) {
      const own = results.slice(cursor, (cursor += sides.length));
      const read: FileDiff[] = own.flatMap((result) => (result.data === undefined ? [] : [result.data]));
      const failed = own.find((result) => result.data === undefined && result.isError);
      const error: string | null = failed?.error?.message ?? null;
      const loading: boolean = own.some((result) => result.data === undefined && !result.isError);
      const previous: FileDiff[] | undefined = complete.current.get(path);
      if (error === null && previous !== undefined && own.some((result) => result.isFetching)) {
        map.set(path, { diffs: previous, loading: false, error, held: true });
        continue;
      }
      if (error !== null) complete.current.delete(path);
      else if (!loading) complete.current.set(path, read);
      map.set(path, { diffs: read, loading, error, held: false });
    }
    for (const path of complete.current.keys()) if (!map.has(path)) complete.current.delete(path);
    return map;
  }, [requests, resultsKey]);

  const versions: string = requests
    .flatMap(({ path, sides }) => sides.map((side) => `${path}\u0000${side}`))
    .map((side, index) => `${side}\u0000${results[index]?.dataUpdatedAt ?? 0}`)
    .join("\u0001");
  return { diffs, folders, versions };
}
