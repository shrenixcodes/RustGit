import { useMemo } from "react";
import type { Language } from "../features/changes/highlight";
import type { ConflictVersions } from "../services/types";
import { buildSideComparison } from "./conflictLines";
import { SideHeads, SideRows, type SideName } from "./SideLines";

/** Builds the sticky column labels for a conflict view. */
export const headsOf = (versions: ConflictVersions, withBase: boolean): Array<{ side: SideName; label: string }> => [
  { side: "ours", label: versions.oursLabel },
  ...(withBase ? [{ side: "base", label: "the last version both had" } as const] : []),
  { side: "theirs", label: versions.theirsLabel },
];

/** What each side did to the whole file, also where Git could merge it by itself. */
export function ConflictVersionsView({ versions, language }: { versions: ConflictVersions; language: Language | null }) {
  const { base } = versions;
  const { parts, columns } = useMemo(
    () => buildSideComparison({ ours: versions.ours ?? "", theirs: versions.theirs ?? "", base }),
    [versions.ours, versions.theirs, base],
  );
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pb-4 pl-8">
      <div className="sticky top-0 z-10 bg-canvas">
        <SideHeads sides={headsOf(versions, base !== null)} />
      </div>
      {base === null && <p className="pb-2 text-fg-secondary">Both sides added this file, so there is no earlier version.</p>}
      <SideRows parts={parts} columns={columns} language={language} numbers />
    </div>
  );
}
