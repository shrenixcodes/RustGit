import { useEffect, useRef } from "react";
import { useQueries, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from "@tanstack/react-query";
import { listenTauriEvent } from "./events";
import { ipc, type IpcError } from "./ipc";
import { queryKeys } from "./queryClient";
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
  const onFinishedRef = useRef(onFinished);
  useEffect(() => {
    onFinishedRef.current = onFinished;
  }, [onFinished]);
  useEffect(
    () =>
      listenTauriEvent<GithubSignInFinished>("github-sign-in-finished", (event) => {
        void client.invalidateQueries({ queryKey: githubStatusKey });
        onFinishedRef.current(event.payload);
      }),
    [client],
  );
}

const NOREPLY = /^(?:\d+\+)?([^@+]+)@users\.noreply\.github\.com$/i;

/** The name of the GitHub account, where the address says it. */
const loginIn = (email: string): string | null => NOREPLY.exec(email)?.[1] ?? null;

/** The oldest commit of an author that has been read: of all of them, the one most likely to be on GitHub. */
function oldestCommitOf(client: QueryClient, repositoryId: number, email: string): string | null {
  let oldestOid: string | null = null;
  let oldestTime = Infinity;
  for (const [, log] of client.getQueriesData<{ pages: LogPage[] }>({ queryKey: queryKeys.logAll(repositoryId) })) {
    for (const page of log?.pages ?? []) {
      for (const commit of page.commits) {
        if (commit.authorEmail.toLowerCase() === email && commit.authorTime < oldestTime) {
          oldestTime = commit.authorTime;
          oldestOid = commit.oid;
        }
      }
    }
  }
  return oldestOid;
}

/**
 * The GitHub accounts of authors, or their names in the commits until, and
 * unless, GitHub says so. It is asked once per address, and only when `ask`
 * and at least one commit by that author is loaded.
 */
export function useAuthorNames(repositoryId: number, people: readonly { name: string; email: string }[], ask: boolean): string[] {
  const client: QueryClient = useQueryClient();
  const logins = useQueries({
    queries: people.map((person) => {
      const email: string = person.email.toLowerCase();
      const needsLookup: boolean = ask && loginIn(email) === null;
      const oid: string | null = needsLookup ? oldestCommitOf(client, repositoryId, email) : null;
      return {
        queryKey: queryKeys.githubLogin(repositoryId, email),
        queryFn: async (): Promise<string | null> => {
          const targetOid: string | null = oid ?? oldestCommitOf(client, repositoryId, email);
          if (targetOid === null) {
            throw new Error("No loaded commit for author yet.");
          }
          return ipc.githubCommitAuthor(repositoryId, targetOid);
        },
        enabled: needsLookup && oid !== null,
        staleTime: Infinity,
        gcTime: 30 * 60_000,
        // Without a network, or past GitHub's limit, the names in the commits do.
        retryOnMount: false,
      };
    }),
  });
  return people.map((person, index) => loginIn(person.email) ?? logins[index]?.data ?? person.name);
}
