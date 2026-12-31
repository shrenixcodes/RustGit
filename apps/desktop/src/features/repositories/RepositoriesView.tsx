import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Ellipsis, Pin, PinOff, Search } from "lucide-react";
import { formatShortcut } from "../../app/shortcuts";
import { Button, IconButton } from "../../components/Button";
import { ErrorNotice } from "../../components/ErrorNotice";
import { Input } from "../../components/Input";
import { Menu } from "../../components/Menu";
import { Page } from "../../components/Page";
import { PathText } from "../../components/PathText";
import { useTimedFlag } from "../../components/useTimedFlag";
import { useGitInfo, useRepositories } from "../../services/queries";
import type { RepositoryEntry } from "../../services/types";
import { notify } from "../../stores/notices";
import { useUi, type OpenFailure } from "../../stores/ui";
import { useWorkspace } from "../../stores/workspace";
import { LinesPicture } from "../history/LinesPicture";
import { formatRelative } from "../history/time";
import { filterRepositories } from "./filterRepositories";
import { RepositoryTile } from "./RepositoryTile";
import { useRepositoryActions, type RepositoryActions } from "./useRepositoryActions";

/**
 * Every repository RustGit knows, and the ways to a new one. `start` is the
 * page of the app while no repository is open; otherwise it is one of the
 * pages over the history.
 */
export function RepositoriesView({ start = false }: { start?: boolean }) {
  const repositories = useRepositories();
  const none: boolean = repositories.data?.length === 0;
  const actions: RepositoryActions = useRepositoryActions();
  const { setForm } = useUi.getState();

  const ways = (
    <div className="flex flex-wrap gap-2">
      <Button title={formatShortcut("Mod+O")} onClick={() => void actions.openFolder()}>
        Open a folder…
      </Button>
      <Button onClick={() => setForm("clone")}>Clone…</Button>
      <Button title={formatShortcut("Mod+N")} onClick={() => setForm("create")}>
        New repository…
      </Button>
    </div>
  );
  if (!start) {
    return (
      <Page title="Repositories" note={none ? "No repositories yet" : "Taking one off this list leaves its files as they are."}>
        {ways}
        <Troubles actions={actions} />
        <RepositoryList actions={actions} />
      </Page>
    );
  }
  return (
    <div className="flex min-h-0 flex-1">
      <div className="flex w-[720px] max-w-full shrink-0 flex-col gap-6 px-12 pt-12">
        <header>
          <h1 className="rg-headline">{none ? "No repositories yet" : "Choose a repository"}</h1>
          <p className="mt-2.5 max-w-[56ch] text-lg text-fg-secondary">
            {none ? "Open a folder that already uses Git, clone a repository from the internet, or start a new one." : "Open one of these, or use the keys above for another one."}
          </p>
          {/* With a list there are the keys of the device; somebody who starts looks here first. */}
          {none && <div className="mt-6">{ways}</div>}
        </header>
        <Troubles actions={actions} />
        <RepositoryList actions={actions} scrolls />
      </div>
      <div className="flex min-w-0 flex-1 justify-end overflow-hidden max-[1000px]:hidden">
        <LinesPicture className="h-full w-full max-w-[760px]" />
      </div>
    </div>
  );
}

/** What stands in the way and does not belong to one repository of the list. */
function Troubles({ actions }: { actions: RepositoryActions }) {
  const git = useGitInfo();
  const repositories = useRepositories();
  const failure: OpenFailure | null = useUi((state) => state.openFailure);
  const ofFolder: OpenFailure | null = failure !== null && !repositories.data?.some((entry) => entry.id === failure.repositoryId) ? failure : null;
  const notThere: boolean = ofFolder?.error.kind === "not_a_repository";
  const folder: string | null = ofFolder?.path ?? null;
  return (
    <>
      {git.isError && git.error.kind === "git_not_found" && <ErrorNotice title="Git is not installed" error={git.error} />}
      {repositories.isError && <ErrorNotice title="Could not read the list of repositories" error={repositories.error} />}
      {ofFolder !== null && (
        <ErrorNotice
          title={ofFolder.title}
          error={ofFolder.error}
          {...(notThere ? { hint: "This folder is not a Git repository. You can make it one: the files in it stay as they are." } : {})}
          actions={
            <>
              {notThere && folder !== null && <Button onClick={() => useUi.getState().setForm("create", folder)}>Create a repository in it…</Button>}
              <Button onClick={() => void actions.openFolder()}>Choose another folder…</Button>
            </>
          }
        />
      )}
    </>
  );
}

/** From this many on, looking takes longer than typing. */
const WORTH_SEARCHING = 5;

function RepositoryList({ actions, scrolls = false }: { actions: RepositoryActions; scrolls?: boolean }) {
  const repositories = useRepositories();
  const activeId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const failure: OpenFailure | null = useUi((state) => state.openFailure);
  const [query, setQuery] = useState<string>("");
  const [opening, setOpening] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const visible: RepositoryEntry[] = useMemo(() => filterRepositories(repositories.data ?? [], query), [repositories.data, query]);

  const open = (entry: RepositoryEntry): void => {
    setOpening(entry.id);
    void actions.open(entry.id).finally(() => setOpening((current) => (current === entry.id ? null : current)));
  };
  /** Arrows go from one row (including its pin/menu controls) to the next, and up from the first row into the field. */
  const onArrow = (event: KeyboardEvent<HTMLElement>): void => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const active: HTMLElement | null = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (active?.closest("[role='menu']") != null) return;
    const names: HTMLElement[] = [...(list.current?.querySelectorAll<HTMLElement>("[data-name]") ?? [])];
    const rowItem: HTMLElement | null = active?.closest("li") ?? null;
    const rowButton: HTMLElement | null = rowItem !== null && list.current?.contains(rowItem) === true ? rowItem.querySelector<HTMLElement>("[data-name]") : null;
    const at: number = rowButton !== null ? names.indexOf(rowButton) : -1;
    if (event.key === "ArrowDown") {
      const next: HTMLElement | undefined = at < 0 ? names[0] : names[at + 1];
      if (next === undefined) return;
      event.preventDefault();
      next.focus();
      return;
    }
    if (at < 0) return;
    const prev: HTMLElement | null | undefined = at === 0 ? event.currentTarget.querySelector<HTMLElement>("input") : names[at - 1];
    if (prev == null) return;
    event.preventDefault();
    prev.focus();
  };

  if (repositories.isPending) return scrolls ? <p className="rg-late text-fg-muted">Reading repositories…</p> : null;
  if (repositories.data === undefined || repositories.data.length === 0) return null;
  return (
    <div onKeyDown={onArrow} className={scrolls ? "flex min-h-0 flex-1 flex-col" : ""}>
      {repositories.data.length >= WORTH_SEARCHING && (
        <Input
          type="search"
          aria-label="Find a repository"
          placeholder="Name or folder"
          icon={<Search aria-hidden className="size-4" />}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && visible[0] !== undefined) open(visible[0]);
          }}
          className="mb-3 shrink-0"
        />
      )}
      {visible.length === 0 && <p className="text-fg-muted">Nothing here matches “{query.trim()}”.</p>}
      <ul ref={list} aria-label="Repositories" className={`-mx-3 ${scrolls ? "min-h-0 overflow-y-auto pb-12" : ""}`}>
        {visible.map((entry) => (
          <Row key={entry.id} entry={entry} active={entry.id === activeId} opening={entry.id === opening} actions={actions} onOpen={() => open(entry)}>
            {failure?.repositoryId === entry.id && <NotOpened entry={entry} failure={failure} actions={actions} onAgain={() => open(entry)} />}
          </Row>
        ))}
      </ul>
    </div>
  );
}

interface RowProps {
  entry: RepositoryEntry;
  active: boolean;
  opening: boolean;
  actions: RepositoryActions;
  onOpen: () => void;
  children: ReactNode;
}

function Row({ entry, active, opening, actions, onOpen, children }: RowProps) {
  const detailsId: string = useId();
  const [copied, markCopied] = useTimedFlag();
  const quiet = "opacity-0 group-hover/repository:opacity-100 group-focus-within/repository:opacity-100 focus-visible:opacity-100";
  const copyPath = (): void => {
    if (navigator.clipboard?.writeText === undefined) {
      notify("Clipboard is not available.", { tone: "attention" });
      return;
    }
    void navigator.clipboard.writeText(entry.path).then(
      () => {
        markCopied();
        notify(`Copied ${entry.path}.`);
      },
      () => notify("Could not copy the path.", { tone: "attention" }),
    );
  };
  return (
    <li>
      <div className="group/repository rg-tile-press relative flex min-h-12 items-center gap-3 rounded-lg px-3 transition-colors hover:bg-hover">
        <RepositoryTile name={entry.name} path={entry.path} />
        <button
          type="button"
          data-name
          aria-label={`Open ${entry.name}`}
          aria-describedby={detailsId}
          onClick={onOpen}
          // The whole row is the button; its other buttons lie on top.
          className="min-w-0 flex-1 py-1.5 text-left after:absolute after:inset-0 after:rounded-lg focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-focus"
        >
          <span className="block truncate font-semibold">{entry.name}</span>
          <span id={detailsId} className="flex items-baseline gap-4 text-sm text-fg-muted">
            <PathText path={entry.path} />
            <span className="ml-auto shrink-0">
              {active ? "open now" : opening ? <span className="rg-late">Opening…</span> : entry.lastOpenedAt === null ? "not opened yet" : `opened ${lowerFirst(formatRelative(entry.lastOpenedAt))}`}
            </span>
          </span>
        </button>
        <span className="relative z-10 flex items-center">
          <IconButton label={entry.pinned ? `Unpin ${entry.name}` : `Pin ${entry.name} to the top`} pressed={entry.pinned} onClick={() => actions.setPinned(entry, !entry.pinned)} className={entry.pinned ? "" : quiet}>
            {entry.pinned ? <PinOff aria-hidden className="size-3.5" /> : <Pin aria-hidden className="size-3.5" />}
          </IconButton>
          <Menu
            label={`More for ${entry.name}`}
            align="end"
            items={[
              { id: "copy", label: copied ? "Copied" : "Copy path", run: copyPath },
              { id: "locate", label: "It was moved…", run: () => void actions.locate(entry) },
              { id: "remove", label: "Remove from list", group: true, run: () => void actions.remove(entry) },
            ]}
            className={`inline-flex size-7 items-center justify-center rounded-lg text-fg-secondary transition-colors hover:bg-fill hover:text-fg aria-expanded:bg-fill aria-expanded:opacity-100 ${quiet}`}
            trigger={<Ellipsis aria-hidden className="size-4" />}
          />
        </span>
      </div>
      {children}
    </li>
  );
}

/** "Yesterday, 11:20" in the middle of a sentence. */
const lowerFirst = (text: string): string => text.replace(/^Yesterday/, "yesterday");

/** Why a repository of the list did not open, and what helps. */
function NotOpened({ entry, failure, actions, onAgain }: { entry: RepositoryEntry; failure: OpenFailure; actions: RepositoryActions; onAgain: () => void }) {
  const { kind } = failure.error;
  const hint: string | undefined =
    kind === "invalid_path"
      ? "The folder is not there. If it was moved or renamed, show where it is now; if it is on another drive, connect that and try again."
      : kind === "not_a_repository"
        ? "The folder is there, but it is not a Git repository any more. If the repository was moved, show where it is now."
        : undefined;
  return (
    <div className="px-3 pt-1 pb-3">
      <ErrorNotice
        title={failure.title}
        error={failure.error}
        {...(hint === undefined ? {} : { hint })}
        actions={
          <>
            {hint !== undefined && <Button onClick={() => void actions.locate(entry)}>Locate…</Button>}
            <Button onClick={onAgain}>Try again</Button>
            <Button onClick={() => void actions.remove(entry)}>Remove from list</Button>
          </>
        }
      />
    </div>
  );
}
