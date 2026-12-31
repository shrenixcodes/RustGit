import { useMemo } from "react";
import { Button } from "../components/Button";
import { languageOf } from "../features/changes/highlight";
import type { ConflictSide } from "../services/types";
import { buildDeletedComparison } from "./conflictLines";
import { Foot, Head, type ConflictPartProps } from "./ConflictResolver";
import { SideHeads, SideRows, type SideName } from "./SideLines";

/** One side has the file and the other has deleted it: there is one question, and two answers. */
export function ConflictDeletedFile({ path, versions, busy, back, problem, submit }: ConflictPartProps) {
  const { base, ours, theirs, oursSize, theirsSize, workingId, binary, tooLarge } = versions;
  const gone: ConflictSide = oursSize === null ? "ours" : "theirs";
  const kept: ConflictSide | null = oursSize !== null ? "ours" : theirsSize !== null ? "theirs" : null;
  const text: string | null = kept === "ours" ? ours : theirs;
  const opaque: boolean = binary || tooLarge;
  const comparison = useMemo(() => {
    if (opaque || kept === null || text === null) return null;
    return buildDeletedComparison(base ?? "", kept, text);
  }, [base, text, kept, opaque]);
  const label: string = kept === "ours" ? versions.oursLabel : versions.theirsLabel;
  return (
    <>
      <Head path={path} back={back} />
      <p className="shrink-0 pr-5 pb-2 pl-8">
        <strong className="font-bold">
          {kept === null ? "Both sides deleted or renamed this file." : gone === "ours" ? "Ours deleted this file, and theirs changed it." : "Theirs deleted this file, and ours changed it."}
        </strong>{" "}
        <span className="text-fg-secondary">{kept !== null && !opaque && "Here is what the change was."}</span>
      </p>
      <div className="min-h-0 flex-1 overflow-y-auto pb-4 pl-8">
        {comparison === null ? (
          kept !== null && <p className="text-fg-muted">{binary ? "This is a binary file, so there is no text to show." : "This file is too large to be shown here."}</p>
        ) : (
          <>
            <div className="sticky top-0 z-10 bg-canvas">
              <SideHeads
                sides={[
                  { side: "base", label: "the last version both had" },
                  { side: kept as SideName, label },
                ]}
              />
            </div>
            <SideRows parts={comparison.parts} columns={comparison.columns} language={languageOf(path)} numbers />
          </>
        )}
      </div>
      <Foot problem={problem}>
        {kept !== null && (
          <Button
            disabled={busy}
            // What was edited on disk meanwhile is part of the file that is kept.
            onClick={() => void submit(versions.working === "" ? { kind: kept } : { kind: "on_disk" }, `${path} stays.`, workingId)}
          >
            Keep the file
          </Button>
        )}
        <Button variant="danger-text" disabled={busy} onClick={() => void submit({ kind: gone }, `${path} is deleted.`, workingId)}>
          Delete the file
        </Button>
      </Foot>
    </>
  );
}
