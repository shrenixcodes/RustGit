import { MoreHorizontal } from "lucide-react";
import { Button } from "../components/Button";
import { Menu, type MenuItem } from "../components/Menu";
import { branchItems, describeUpstream, type BranchPlace } from "../features/branches/branchItems";
import type { BranchInk } from "../features/history/lines";
import { RefNames, isCurrent } from "../features/history/RefNames";
import { formatRelative } from "../features/history/time";
import { useRemotes } from "../services/repositoryQueries";
import type { HeadState, RefEntry } from "../services/types";

/** What is said with a word; everything else is in the menu beside it. */
const VISIBLE: ReadonlySet<string> = new Set(["switch", "merge", "compare"]);
const KIND: Record<RefEntry["kind"], string> = { local: "branch", remote: "remote branch", tag: "tag" };

interface BranchesHereProps {
  repositoryId: number;
  refs: readonly RefEntry[];
  head: HeadState | undefined;
  /** Colours of the line they are on. */
  ink: BranchInk;
}

/** The branches and tags at a place on the map, and what one can do with each of them. */
export function BranchesHere({ repositoryId, refs, head, ink }: BranchesHereProps) {
  const remotes = useRemotes(repositoryId);
  const place: BranchPlace = { repositoryId, head, remotes: remotes.data ?? [] };
  if (refs.length === 0) return null;
  return (
    <ul aria-label="Branches and tags here" className="mr-16 mb-5 ml-8 border-y border-divider py-1.5">
      {refs.map((entry) => (
        <Branch key={entry.fullName} entry={entry} head={head} ink={ink} items={branchItems(entry, place)} />
      ))}
    </ul>
  );
}

function Branch({ entry, head, ink, items }: { entry: RefEntry; head: HeadState | undefined; ink: BranchInk; items: readonly MenuItem[] }) {
  const current: boolean = isCurrent(entry, head);
  const words: readonly MenuItem[] = items.filter((item) => VISIBLE.has(item.id));
  const rest: readonly MenuItem[] = items.filter((item) => !VISIBLE.has(item.id));
  return (
    <li className="flex min-h-9 flex-wrap items-center gap-x-4 text-fg-muted">
      <RefNames refs={[entry]} head={head} detachedHead={false} ink={ink} max={1} wraps />
      <span>{current ? "current branch" : KIND[entry.kind]}</span>
      {entry.kind === "local" && <span>{describeUpstream(entry)}</span>}
      {entry.kind !== "tag" && <span>last commit {formatRelative(entry.lastCommitTime)}</span>}
      <span className="-mr-2 ml-auto flex flex-wrap items-center">
        {words.map((item) => (
          <Button key={item.id} variant="text" disabled={item.disabled === true} onClick={item.run}>
            {item.label}
          </Button>
        ))}
        <Menu
          label={`More for ${entry.shortName}`}
          items={rest}
          align="end"
          trigger={<MoreHorizontal aria-hidden className="size-4" />}
          className="inline-flex size-7 items-center justify-center rounded-lg text-fg-secondary transition-colors hover:bg-fill hover:text-fg"
        />
      </span>
    </li>
  );
}
