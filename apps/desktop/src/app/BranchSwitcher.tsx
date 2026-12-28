import { useMemo, useRef, useState } from "react";
import { Check } from "lucide-react";
import { Button } from "../components/Button";
import { Picker, type PickerOption } from "../components/Picker";
import { Popover } from "../components/Popover";
import { branchItems, describeUpstream } from "../features/branches/branchItems";
import { branchNameFrom, remoteBranches } from "../features/branches/names";
import { formatRelative } from "../features/history/time";
import { useRefs } from "../services/queries";
import { useRemotes } from "../services/repositoryQueries";
import type { BranchStatus, RefEntry, Remote } from "../services/types";
import { askGit } from "../stores/gitAction";
import { useUi } from "../stores/ui";
import { formatShortcut } from "./shortcuts";

/** What the display calls the place where the next commit goes. */
export function branchTitle({ head, oid }: BranchStatus): string {
  return head ?? oid?.slice(0, 7) ?? "?";
}

interface BranchSwitcherProps {
  repositoryId: number;
  branch: BranchStatus;
  /** Size of the letters on the display, and how many lines small ones may take. */
  letters?: "large" | "small";
  lines?: 1 | 2;
}

/** What is checked out, in the letters of the display, and under it the way to every other branch. */
export function BranchSwitcher({ repositoryId, branch, letters = "large", lines = 2 }: BranchSwitcherProps) {
  const open: boolean = useUi((state) => state.switcher === "branch");
  const setSwitcher = useUi((state) => state.setSwitcher);
  const trigger = useRef<HTMLButtonElement>(null);
  const name: string = branchTitle(branch);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${branch.head === null ? `No branch, ${name}` : `Branch ${name}`}. Switch branch`}
        title={`${name}\nSwitch branch (${formatShortcut("Mod+B")})`}
        onClick={() => setSwitcher(open ? null : "branch")}
        className={`flex min-w-0 items-center rounded-md text-left text-screen-strong hover:bg-screen-hover hover:shadow-[0_0_0_4px_var(--rg-screen-hover)] ${lines === 1 ? "" : "h-14 max-w-full self-start"}`}
      >
        {/* A display breaks a line where it ends. */}
        <span className={letters === "large" ? "rg-pixel-large truncate" : lines === 1 ? "rg-pixel truncate" : "rg-pixel line-clamp-2 break-all"}>{name}</span>
      </button>
      {open && (
        <Popover anchor={trigger} onClose={() => setSwitcher(null)} scrolls={false} className="w-[min(440px,calc(100vw-16px))]">
          <BranchPicker
            repositoryId={repositoryId}
            onClose={() => {
              setSwitcher(null);
              trigger.current?.focus();
            }}
          />
        </Popover>
      )}
    </>
  );
}

const NO_REFS: readonly RefEntry[] = [];
const NO_REMOTES: readonly Remote[] = [];

/** Every word has to be somewhere in the name; names that start with the text come first. */
export function findBranches(entries: readonly RefEntry[], query: string): RefEntry[] {
  const words: string[] = query.toLowerCase().split(/\s+/).filter((word) => word !== "");
  if (words.length === 0) return [...entries];
  const found: RefEntry[] = entries.filter((entry) => words.every((word) => entry.shortName.toLowerCase().includes(word)));
  const first = (entry: RefEntry): number => (entry.shortName.toLowerCase().startsWith(words[0] as string) ? 0 : 1);
  return found.sort((a, b) => first(a) - first(b));
}

function BranchPicker({ repositoryId, onClose }: { repositoryId: number; onClose: () => void }) {
  const list = useRefs(repositoryId);
  const remotes: readonly Remote[] = useRemotes(repositoryId).data ?? NO_REMOTES;
  const [query, setQuery] = useState<string>("");
  const refs: readonly RefEntry[] = list.data?.refs ?? NO_REFS;
  const head = list.data?.head;
  const current: string | null = head?.kind === "branch" ? head.name : null;

  const { local, remote } = useMemo(() => {
    const newest = (a: RefEntry, b: RefEntry): number => b.lastCommitTime - a.lastCommitTime;
    const here: RefEntry[] = refs.filter((ref) => ref.kind === "local").sort((a, b) => Number(b.shortName === current) - Number(a.shortName === current) || newest(a, b));
    return { local: here, remote: remoteBranches(refs, remotes).sort(newest) };
  }, [refs, remotes, current]);

  const option = (entry: RefEntry, group?: string): PickerOption => {
    const isHere: boolean = entry.kind === "local" && entry.shortName === current;
    const { ahead, behind } = entry;
    const distance: string = entry.kind === "local" && ((ahead ?? 0) > 0 || (behind ?? 0) > 0) ? describeUpstream(entry).replace(/ \(.*\)$/, "") : "";
    return {
      id: entry.fullName,
      group,
      label: `${entry.shortName}${isHere ? ", checked out" : ""}${distance === "" ? "" : `, ${distance}`}`,
      content: (
        <>
          <span title={entry.shortName} className={`min-w-0 truncate ${isHere ? "font-semibold" : ""}`}>
            {entry.shortName}
          </span>
          {isHere && <Check aria-hidden className="size-4 shrink-0 text-fg-secondary" />}
          <span className="ml-auto shrink-0 pl-3 text-sm text-fg-muted">{distance !== "" ? distance : formatRelative(entry.lastCommitTime)}</span>
        </>
      ),
      menu: branchItems(entry, { repositoryId, head, remotes }).map((item) => ({
        ...item,
        run: () => {
          onClose();
          item.run();
        },
      })),
      run: () => {
        onClose();
        if (!isHere) askGit({ kind: "switch", name: entry.shortName });
      },
    };
  };

  const name: string = branchNameFrom(query);
  const here: string = current ?? "the current commit";
  const create = (as?: string): void => {
    onClose();
    askGit({ kind: "create", startPoint: null, from: here, ...(as === undefined ? {} : { name: as }) });
  };
  const foundRemote: RefEntry[] = findBranches(remote, query);
  const options: PickerOption[] = [
    ...findBranches(local, query).map((entry) => option(entry)),
    ...foundRemote.map((entry) => option(entry, "Only on a remote")),
    ...(name === "" || refs.some((ref) => ref.kind === "local" && ref.shortName === name)
      ? []
      : [{ id: "new", label: `New branch ${name}`, content: <span className="truncate">New branch “{name}”…</span>, run: () => create(name) }]),
  ];

  return (
    <Picker
      label="Branches"
      placeholder="Find a branch, or name a new one"
      query={query}
      onQuery={setQuery}
      options={options}
      // Enter goes back to the branch before.
      start={current !== null && local.length > 1 ? 1 : 0}
      empty={list.isPending ? <span className="rg-late">Reading the branches…</span> : list.isError ? "RustGit could not read the branches." : "No branches yet. The first commit makes one."}
      onClose={onClose}
      footer={
        <Button variant="text" onClick={() => create()}>
          New branch…
        </Button>
      }
    />
  );
}
