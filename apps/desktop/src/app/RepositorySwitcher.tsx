import { useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Pin } from "lucide-react";
import { Button } from "../components/Button";
import { PathText } from "../components/PathText";
import { Picker, type PickerOption } from "../components/Picker";
import { Popover } from "../components/Popover";
import { filterRepositories } from "../features/repositories/filterRepositories";
import { RepositoryTile } from "../features/repositories/RepositoryTile";
import { useRepositoryActions } from "../features/repositories/useRepositoryActions";
import { useRepositories } from "../services/queries";
import type { RepositoryEntry } from "../services/types";
import { useUi } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { formatShortcut } from "./shortcuts";

/** The name of the repository on the display, and under it the way to every other one. */
export function RepositorySwitcher({ compact = false }: { compact?: boolean }) {
  const repositories = useRepositories();
  const activeId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const open: boolean = useUi((state) => state.switcher === "repository");
  const setSwitcher = useUi((state) => state.setSwitcher);
  const trigger = useRef<HTMLButtonElement>(null);
  const current: RepositoryEntry | undefined = repositories.data?.find((entry) => entry.id === activeId);
  const close = (): void => {
    setSwitcher(null);
    trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={current === undefined ? "Choose a repository" : `Repository ${current.name}. Switch repository`}
        title={current === undefined ? undefined : `${current.path}\nSwitch repository (${formatShortcut("Mod+P")})`}
        onClick={() => setSwitcher(open ? null : "repository")}
        className={`rg-print relative flex min-w-0 items-center gap-1 rounded-sm before:absolute before:-inset-1 hover:bg-screen-hover hover:text-screen-strong hover:shadow-[0_0_0_4px_var(--rg-screen-hover)] aria-expanded:text-screen-strong ${compact ? "shrink-[2]" : "max-w-full self-start"}`}
      >
        {/* Next to the branch there is no room for it in a very narrow window. */}
        <span className={`truncate ${compact && current !== undefined ? "max-[700px]:hidden" : ""}`}>{current?.name ?? "Choose a repository"}</span>
        <ChevronDown aria-hidden strokeWidth={2.4} className="size-3 shrink-0" />
      </button>
      {open && (
        <Popover anchor={trigger} onClose={() => setSwitcher(null)} scrolls={false} className="w-[min(440px,calc(100vw-16px))]">
          <RepositoryPicker onClose={close} />
        </Popover>
      )}
    </>
  );
}

function RepositoryPicker({ onClose }: { onClose: () => void }) {
  const repositories = useRepositories();
  const activeId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const { open, openFolder, remove, setPinned } = useRepositoryActions();
  const setForm = useUi((state) => state.setForm);
  const setSheet = useUi((state) => state.setSheet);
  const [query, setQuery] = useState<string>("");
  const visible: RepositoryEntry[] = useMemo(() => filterRepositories(repositories.data ?? [], query), [repositories.data, query]);

  const options: PickerOption[] = visible.map((entry) => ({
    id: String(entry.id),
    label: `${entry.name}, ${entry.path}`,
    content: (
      <>
        <RepositoryTile name={entry.name} path={entry.path} />
        <span className="flex min-w-0 flex-1 flex-col py-1.5">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-semibold">{entry.name}</span>
            {entry.pinned && <Pin aria-label="Pinned" className="size-3 shrink-0 fill-current text-fg-muted" />}
          </span>
          <PathText path={entry.path} className="text-sm text-fg-muted" />
        </span>
        {entry.id === activeId && <Check aria-label="open now" className="size-4 shrink-0 text-fg-secondary" />}
      </>
    ),
    menu: [
      { id: "pin", label: entry.pinned ? "Unpin" : "Pin to the top", run: () => setPinned(entry, !entry.pinned) },
      { id: "copy", label: "Copy path", run: () => void navigator.clipboard?.writeText(entry.path) },
      { id: "remove", label: "Remove from the list", group: true, run: () => void remove(entry) },
    ],
    run: () => {
      onClose();
      if (entry.id !== activeId) void open(entry.id);
    },
  }));

  const foot = (label: string, run: () => void) => (
    <Button
      variant="text"
      onClick={() => {
        onClose();
        run();
      }}
    >
      {label}
    </Button>
  );
  return (
    <Picker
      label="Repositories"
      placeholder="Find a repository"
      query={query}
      onQuery={setQuery}
      options={options}
      // Enter goes back to the one before.
      start={visible[0]?.id === activeId ? 1 : 0}
      empty={repositories.data?.length === 0 ? "No repositories yet." : `No repository matches “${query.trim()}”.`}
      onClose={onClose}
      footer={
        <>
          {foot("Open a folder…", () => void openFolder())}
          {foot("Clone…", () => setForm("clone"))}
          {foot("New…", () => setForm("create"))}
          <span className="flex-1" />
          {foot("All repositories…", () => setSheet("repositories"))}
        </>
      }
    />
  );
}
