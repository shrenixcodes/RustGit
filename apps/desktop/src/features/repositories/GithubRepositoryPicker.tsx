import { useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Check, Search } from "lucide-react";
import { Button } from "../../components/Button";
import { EmptyState } from "../../components/EmptyState";
import { FIELD, Input } from "../../components/Input";
import { useGithubStatus } from "../../services/github";
import { ipc, type IpcError } from "../../services/ipc";
import type { GithubRepository } from "../../services/types";
import { useUi } from "../../stores/ui";

/** Repositories per page of the backend's GitHub listing. */
const PAGE_SIZE = 100;

/** Case-insensitive match on the owner/name and description. */
export function filterGithubRepositories(repositories: readonly GithubRepository[], query: string): GithubRepository[] {
  const needle: string = query.trim().toLowerCase();
  if (needle === "") return [...repositories];
  return repositories.filter(({ fullName, description }) => fullName.toLowerCase().includes(needle) || (description ?? "").toLowerCase().includes(needle));
}

interface GithubRepositoryPickerProps {
  chosen: GithubRepository | null;
  onChoose: (repository: GithubRepository) => void;
  /** Initial-focus target (search input when signed in, or connect button otherwise). */
  field: RefObject<HTMLElement | null>;
}

/** The repositories of the connected GitHub account, one of which can be chosen. */
export function GithubRepositoryPicker({ chosen, onChoose, field }: GithubRepositoryPickerProps) {
  const status = useGithubStatus();
  const [query, setQuery] = useState<string>("");
  const connected: boolean = status.data?.account != null;
  const repositories = useInfiniteQuery<GithubRepository[], IpcError, GithubRepository[], string[], number>({
    queryKey: ["github-repositories"],
    queryFn: ({ pageParam }) => ipc.githubListRepositories(pageParam),
    initialPageParam: 1,
    // A full page may have more after it.
    getNextPageParam: (last, pages) => (last.length >= PAGE_SIZE ? pages.length + 1 : undefined),
    select: (data) => data.pages.flat(),
    enabled: connected,
    staleTime: 60_000,
    retry: false,
  });
  const shown: GithubRepository[] = useMemo(() => filterGithubRepositories(repositories.data ?? [], query), [repositories.data, query]);

  if (status.isPending) {
    return (
      <Frame>
        <p className="rg-late text-fg-muted">Asking GitHub…</p>
      </Frame>
    );
  }
  if (!connected) return <ConnectFirst field={field} />;

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Enter" || shown[0] === undefined || (chosen !== null && shown.includes(chosen))) return;
    // The first Enter takes the best match, the next one clones it.
    event.preventDefault();
    onChoose(shown[0]);
  };
  return (
    <div className="space-y-2">
      <Input
        ref={(node) => {
          field.current = node;
        }}
        type="search"
        aria-label="Find one of your GitHub repositories"
        placeholder="Name or description"
        icon={<Search aria-hidden className="size-4" />}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
      />
      {repositories.isPending ? (
        <Frame>
          <p className="rg-late text-fg-muted">Loading your repositories…</p>
        </Frame>
      ) : repositories.isError ? (
        <Frame>
          <p role="alert">GitHub did not list your repositories: {repositories.error.message}</p>
          <Button className="mt-3" onClick={() => void repositories.refetch()}>
            Try again
          </Button>
        </Frame>
      ) : (
        <div role="radiogroup" aria-label="Your GitHub repositories" className={`h-60 overflow-y-auto p-1 ${FIELD}`}>
          {shown.map((repository) => (
            <Row key={repository.fullName} repository={repository} chosen={repository.fullName === chosen?.fullName} onChoose={onChoose} />
          ))}
          {shown.length === 0 && (
            <EmptyState
              title={query.trim() === "" ? "No repositories yet" : "No matching repositories"}
              description={query.trim() === "" ? "This account has no repositories yet." : `Nothing here matches “${query.trim()}”.`}
              className="px-4 py-6"
            />
          )}
          {repositories.hasNextPage && (
            <Button variant="text" disabled={repositories.isFetchingNextPage} onClick={() => void repositories.fetchNextPage()} className="mx-0.5">
              {repositories.isFetchingNextPage ? "Loading…" : `Load more than these ${(repositories.data?.length ?? 0).toLocaleString("en")}`}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ repository, chosen, onChoose }: { repository: GithubRepository; chosen: boolean; onChoose: (repository: GithubRepository) => void }) {
  const at: number = repository.fullName.indexOf("/") + 1;
  return (
    <label className={`relative flex min-h-8 items-center gap-2.5 rounded-lg px-2.5 has-focus-visible:outline-2 has-focus-visible:-outline-offset-2 has-focus-visible:outline-focus ${chosen ? "bg-selection" : "hover:bg-hover"}`}>
      <input type="radio" name="github-repository" checked={chosen} onChange={() => onChoose(repository)} className="sr-only" />
      <span className="min-w-0 flex-1 py-1">
        <span className="block truncate">
          <span className="text-fg-muted">{repository.fullName.slice(0, at)}</span>
          <span className="font-semibold">{repository.fullName.slice(at)}</span>
          {repository.private && <span className="ml-2 text-sm text-fg-muted">private</span>}
        </span>
        {repository.description !== null && repository.description !== "" && <span className="block truncate text-sm text-fg-muted">{repository.description}</span>}
      </span>
      {chosen && <Check aria-hidden className="size-4 shrink-0 text-fg-secondary" />}
    </label>
  );
}

function ConnectFirst({ field }: { field: RefObject<HTMLElement | null> }) {
  const connect = (): void => {
    const { setForm, setSheet } = useUi.getState();
    setForm(null);
    setSheet("settings");
  };
  return (
    <Frame>
      <p className="text-fg-secondary">Connect your GitHub account, and all your repositories are listed here. Cloning from an address works without it.</p>
      <Button
        ref={(node) => {
          field.current = node;
        }}
        className="mt-3"
        onClick={connect}
      >
        Connect GitHub…
      </Button>
    </Frame>
  );
}

const Frame = ({ children }: { children: ReactNode }) => <div className="rounded-lg bg-fill px-4 py-3.5">{children}</div>;
