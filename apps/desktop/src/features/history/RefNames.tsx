import { memo, type CSSProperties } from "react";
import { Tag } from "lucide-react";
import type { HeadState, RefEntry } from "../../services/types";

/** Groups references by the commit they point at, current branch first. */
export function refsByCommit(refs: readonly RefEntry[], head: HeadState | undefined): Map<string, RefEntry[]> {
  const order = (ref: RefEntry): number => {
    if (isCurrent(ref, head)) return 0;
    return ref.kind === "local" ? 1 : ref.kind === "remote" ? 2 : 3;
  };
  const map: Map<string, RefEntry[]> = new Map();
  for (const ref of [...refs].sort((a, b) => order(a) - order(b) || a.shortName.localeCompare(b.shortName))) {
    const list: RefEntry[] | undefined = map.get(ref.oid);
    if (list === undefined) map.set(ref.oid, [ref]);
    else list.push(ref);
  }
  return map;
}

export function isCurrent(ref: RefEntry, head: HeadState | undefined): boolean {
  return head?.kind === "branch" && ref.kind === "local" && ref.shortName === head.name;
}

const KIND_LABEL: Record<RefEntry["kind"], string> = { local: "branch", remote: "remote branch", tag: "tag" };

export function describeRef(ref: RefEntry, current: boolean): string {
  return `${current ? "current branch" : KIND_LABEL[ref.kind]} ${ref.shortName}`;
}

interface RefNamesProps {
  refs: readonly RefEntry[];
  head: HeadState | undefined;
  /** True when HEAD is detached at this commit. */
  detachedHead: boolean;
  /** Colour of the commit's lane. */
  color: number;
  max?: number;
  /** The names may go on in the next line, as in an opened commit: none is shortened or left out then. */
  wraps?: boolean;
}

/**
 * The branches and tags of a commit, as labels in the colour of their line.
 * The first one is filled, the others have a frame. A remote branch carries
 * the name of its remote, a tag has a tag beside it.
 */
export const RefNames = memo(function RefNames({ refs, head, detachedHead, color, max = 2, wraps = false }: RefNamesProps) {
  const shown: RefEntry[] = refs.slice(0, max);
  const hidden: RefEntry[] = refs.slice(max);
  return (
    // No box of its own: every name is a part of the row and gives way by itself.
    <span className="contents">
      {detachedHead && (
        <span title="HEAD is at this commit and on no branch" className="shrink-0 rounded-sm px-1.75 text-xs leading-[19px] font-semibold text-warning inset-ring-[1.5px]">
          no branch
        </span>
      )}
      {shown.map((ref: RefEntry, index: number) => (
        <RefName key={ref.fullName} entry={ref} current={isCurrent(ref, head)} color={color} first={index === 0} wraps={wraps} />
      ))}
      {hidden.length > 0 && (
        <span title={hidden.map((ref) => describeRef(ref, false)).join("\n")} className="shrink-0 text-fg-muted">
          +{hidden.length}
        </span>
      )}
    </span>
  );
});

/** Characters that stay readable when a name has to be shortened: at its beginning, and of a long one also at its end. */
const START = 7;
const TAIL = 8;
/** Up to this length a name is not shortened: "main" has to be "main". The first one of a commit has more room. */
const WHOLE = 9;
const FIRST_WHOLE = 16;

function RefName({ entry, current, color, first, wraps }: { entry: RefEntry; current: boolean; color: number; first: boolean; wraps: boolean }) {
  const label: string = describeRef(entry, current);
  const name: string = entry.shortName;
  const cut: number = name.length > 24 ? name.length - TAIL : name.length;
  const whole: boolean = name.length <= (first ? FIRST_WHOLE : WHOLE);
  const room: string = wraps ? "max-w-full" : `${whole ? "shrink-0" : ""} ${first ? "" : "max-[680px]:hidden"}`;
  return (
    <span
      title={label}
      style={{
        // Letters are a good half as wide as they are high; beside them are the frame and a sign.
        ...(wraps || whole ? {} : { minWidth: `calc(${START + name.length - cut} * 0.56em + ${entry.kind === "tag" ? 30 : 14}px)` }),
        ...(first ? { background: `var(--rg-ref-${color})`, color: `var(--rg-ref-ink-${color})` } : { "--tw-inset-ring-color": `var(--rg-lane-${color})` }),
      } as CSSProperties}
      className={`flex items-center gap-1 rounded-sm px-1.75 text-xs leading-[19px] font-semibold ${room} ${first ? "" : "text-fg inset-ring-[1.5px]"}`}
    >
      {entry.kind === "tag" && <Tag aria-hidden strokeWidth={2.4} className="size-3 shrink-0" />}
      <span className="sr-only">{label}</span>
      <span aria-hidden className="flex min-w-0 whitespace-pre">
        <span className="truncate">{name.slice(0, cut)}</span>
        {cut < name.length && <span className="shrink-0">{name.slice(cut)}</span>}
      </span>
    </span>
  );
}
