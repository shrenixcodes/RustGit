import { useMemo, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "../components/Button";
import { ErrorNotice } from "../components/ErrorNotice";
import type { IpcError } from "../services/ipc";
import type { DiffHunk, FileDiff } from "../services/types";
import { buildCanvasRows, type CanvasRow, type LineRef } from "../features/changes/diffModel";
import { languageOf, tokensOf, type Language } from "../features/changes/highlight";
import { useUi } from "../stores/ui";
import { DiffText, HunkTitle, hunkContext, numbersOf } from "./diffParts";

export const FIRST_LINES = 250;
const MORE_LINES = 500;

/** A diff to read, in the layout chosen for all of them. Long ones are shown bit by bit. While it is read, its place is kept free. */
export function ReadOnlyDiff({ diff, height }: { diff: UseQueryResult<FileDiff, IpcError>; height?: number | undefined }) {
  const data: FileDiff | undefined = diff.data;
  const layout = useUi((state) => state.reviewLayout);
  // The first row says which side this is: here there is only one.
  const rows: CanvasRow[] = useMemo(() => (data === undefined ? [] : buildCanvasRows([data], layout).slice(1)), [data, layout]);
  const [limit, setLimit] = useState<number>(FIRST_LINES);

  if (diff.isPending) {
    return (
      <div style={{ minHeight: height }}>
        <p className="rg-late px-3 py-2 text-fg-muted">Reading the diff…</p>
      </div>
    );
  }
  if (diff.isError) return <ErrorNotice title="Could not read the diff" error={diff.error} />;

  const language: Language | null = languageOf(data?.path ?? "");
  const hunks: readonly DiffHunk[] = data?.hunks ?? [];
  const text = (ref: LineRef | null, hunkIndex: number, numbers: "both" | "old" | "new") =>
    ref === null ? <div className="rg-line" /> : <DiffText refLine={ref} tokens={tokensOf(hunks[hunkIndex] as DiffHunk, ref.lineIndex, language)} numbers={numbers} />;
  const more: number = rows.length - limit;

  return (
    <div>
      <div className="rg-code">
        {rows.slice(0, limit).map((row, index) => {
          switch (row.kind) {
            case "note":
              return (
                <p key={index} className="px-4 py-2 font-sans text-base text-fg-muted">
                  {row.text}
                </p>
              );
            case "hunk":
              // The line numbers say where the first one is.
              if (row.hunkIndex === 0 && hunkContext(row.hunk) === "") return null;
              return (
                <div key={index} className={`flex h-8 items-center gap-4 px-4 font-sans text-sm text-fg-muted ${row.hunkIndex === 0 ? "" : "border-t border-divider"}`}>
                  <HunkTitle hunk={row.hunk} />
                </div>
              );
            case "line":
              return <div key={index}>{text(row, row.hunkIndex, numbersOf(hunks[row.hunkIndex] as DiffHunk))}</div>;
            case "split":
              return (
                <div key={index} className="grid grid-cols-2 divide-x divide-divider">
                  {text(row.left, row.hunkIndex, "old")}
                  {text(row.right, row.hunkIndex, "new")}
                </div>
              );
            default:
              return null;
          }
        })}
      </div>
      {more > 0 && (
        <div className="flex gap-1 pt-1">
          <Button variant="text" onClick={() => setLimit(limit + MORE_LINES)}>
            Show {Math.min(MORE_LINES, more).toLocaleString("en")} more lines
          </Button>
          {more > MORE_LINES && rows.length <= 5000 && (
            <Button variant="text" onClick={() => setLimit(rows.length)}>
              Show all {rows.length.toLocaleString("en")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
