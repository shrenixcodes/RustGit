import { useMemo, useRef, useState } from "react";
import { Kbd } from "../components/Kbd";
import { Picker, type PickerOption } from "../components/Picker";
import { useModalDialog } from "../components/useModalDialog";
import { useUi } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { NoticeRegion } from "./NoticeRegion";
import { fuzzyScore, useCommands, type PaletteCommand } from "./paletteCommands";
import { PAGE_DIALOG } from "./shortcuts";

export { fuzzyScore } from "./paletteCommands";

/** Everything RustGit can do, and every place in it, by name. */
export function CommandPalette() {
  const setOpen = useUi((state) => state.setPaletteOpen);
  const [query, setQuery] = useState<string>("");
  const dialog = useRef<HTMLDialogElement>(null);
  const { usual, named } = useCommands();
  const close = (): void => setOpen(false);

  useModalDialog(dialog);

  const typed: string = query.trim();
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const visible: PaletteCommand[] = useMemo(() => {
    if (typed === "") return usual;
    const found: PaletteCommand[] = [...usual, ...named]
      .map((command) => ({ command, score: fuzzyScore(command.title, typed) }))
      .filter((entry): entry is { command: PaletteCommand; score: number } => entry.score !== null)
      .sort((a, b) => b.score - a.score)
      .map((entry) => entry.command);
    if (repositoryId === null) return found;
    const search: PaletteCommand = {
      id: "search-for",
      group: "",
      title: `Search commits for “${typed}”`,
      run: () => {
        useUi.getState().setSearch(typed);
        useUi.getState().requestSearchFocus();
      },
    };
    // What looks like a commit id is hardly the name of a command.
    return /^[0-9a-f]{6,40}$/i.test(typed) ? [search, ...found] : [...found, search];
  }, [usual, named, typed, repositoryId]);

  const options: PickerOption[] = visible.map((command) => ({
    id: command.id,
    label: command.title,
    ...(typed === "" ? { group: command.group } : {}),
    content: (
      <>
        <span className="min-w-0 truncate">{command.title}</span>
        {command.shortcut !== undefined && (
          <span className="ml-auto pl-4">
            <Kbd shortcut={command.shortcut} plain />
          </span>
        )}
      </>
    ),
    run: () => {
      close();
      command.run();
    },
  }));

  return (
    <dialog
      ref={dialog}
      {...PAGE_DIALOG}
      aria-label="Commands"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) close();
      }}
      className="rg-palette-anim mx-auto mt-[12vh] max-h-[min(560px,72vh)] w-[min(600px,calc(100vw-48px))] flex-col overflow-hidden rounded-2xl border border-border bg-elevated p-0 text-base text-fg shadow-popover backdrop:bg-transparent open:flex"
    >
      <Picker label="Commands" placeholder="Do anything, go anywhere" query={query} onQuery={setQuery} options={options} empty={`Nothing matches “${typed}”.`} onClose={close} />
      <NoticeRegion />
    </dialog>
  );
}
