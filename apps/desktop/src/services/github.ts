import { useEffect } from "react";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { ipc, type IpcError } from "./ipc";
import { queryKeys } from "./queries";
import type { GithubSignInFinished, GithubStatus, LogPage } from "./types";

export const githubStatusKey = ["github-status"] as const;

/** Whether this build can sign in to GitHub, and the signed-in account if any. */
export function useGithubStatus(): UseQueryResult<GithubStatus, IpcError> {
  return useQuery({
    queryKey: githubStatusKey,
    queryFn: ipc.githubStatus,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    retry: false,
  });
}

/** Refreshes the account when the background sign-in finishes; `onFinished` receives its result. */
export function useGithubSignInEvents(onFinished: (result: GithubSignInFinished) => void): void {
  const client: QueryClient = useQueryClient();
  useEffect(() => {
    let disposed = false;
    let stop: UnlistenFn | null = null;
    void listen<GithubSignInFinished>("github-sign-in-finished", (event) => {
      void client.invalidateQueries({ queryKey: githubStatusKey });
      onFinished(event.payload);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else stop = unlisten;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [client, onFinished]);
}

const NOREPLY = /^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/i;

/** The name of the GitHub account, where the address says it. */
export const loginIn = (email: string): string | null => NOREPLY.exec(email)?.[1] ?? null;

/** The oldest commit of an author that has been read: of all of them, the one most likely to be on GitHub. */
function oldestCommitOf(client: QueryClient, repositoryId: number, email: string): string | null {
  let oid: string | null = null;
  for (const [, log] of client.getQueriesData<{ pages: LogPage[] }>({ queryKey: queryKeys.logAll(repositoryId) })) {
    for (const page of log?.pages ?? []) for (const commit of page.commits) if (commit.authorEmail.toLowerCase() === email) oid = commit.oid;
  }
  return oid;
}

/**
 * The GitHub accounts of authors, or their names in the commits until, and
 * unless, GitHub says so. It is asked once per address, and only when `ask`.
 */
export function useAuthorNames(repositoryId: number, people: readonly { name: string; email: string }[], ask: boolean): string[] {
  const client: QueryClient = useQueryClient();
  const logins = useQueries({
    queries: people.map((person) => {
      const email: string = person.email.toLowerCase();
      return {
        queryKey: ["github-login", repositoryId, email],
        queryFn: async (): Promise<string | null> => {
          const oid: string | null = oldestCommitOf(client, repositoryId, email);
          return oid === null ? null : ipc.githubCommitAuthor(repositoryId, oid);
        },
        enabled: ask && loginIn(email) === null,
        staleTime: Infinity,
        gcTime: 30 * 60_000,
        // Without a network, or past GitHub's limit, the names in the commits do.
        retryOnMount: false,
      };
    }),
  });
  return people.map((person, index) => loginIn(person.email) ?? logins[index]?.data ?? person.name);
}
