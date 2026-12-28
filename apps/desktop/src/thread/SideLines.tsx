import { memo, useState, type CSSProperties } from "react";
import { Button } from "../components/Button";
import { tokensOfLine, type Language } from "../features/changes/highlight";
import { pieces } from "./diffParts";
import type { SideLine, SidePart, SideRow } from "./conflictLines";

export type SideName = "ours" | "base" | "theirs";

/** A column of a comparison: which text it shows, and where that is in the rows. */
export interface SideColumn {
  side: SideName;
  cell: number;
  /** The whole text, for its colours. */
  lines: readonly string[];
  /** It was not chosen. */
  faded?: boolean;
}

const FIRST_ROWS = 300;
const MORE_ROWS = 600;

/** The grid that the columns and the names above them share. */
export const columnsStyle = (count: number): CSSProperties => ({ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` });

interface SideRowsProps {
  parts: readonly SidePart[];
  columns: readonly SideColumn[];
  language: Language | null;
  numbers: boolean;
  /** Without a limit, for what somebody asked to see. */
  all?: boolean;
}

/** Texts beside each other. What differs from the text they are compared with has the colour of its side. */
export function SideRows({ parts, columns, language, numbers, all = false }: SideRowsProps) {
  const [limit, setLimit] = useState<number>(all ? Infinity : FIRST_ROWS);
  let left: number = limit;
  let hidden = 0;
  return (
    <div className="rg-code overflow-hidden">
      {parts.map((part, index) => {
        if (part.kind === "folded") return left > 0 && <Folded key={index} rows={part.rows} columns={columns} language={language} numbers={numbers} />;
        const rows: readonly SideRow[] = part.rows.slice(0, Math.max(0, left));
        left -= rows.length;
        hidden += part.rows.length - rows.length;
        return rows.map((row, at) => <Row key={`${index}-${at}`} row={row} columns={columns} language={language} numbers={numbers} />);
      })}
      {hidden > 0 && (
        <Button variant="text" onClick={() => setLimit(limit + MORE_ROWS)} className="m-1 font-sans">
          Show {Math.min(MORE_ROWS, hidden).toLocaleString("en")} more lines
        </Button>
      )}
    </div>
  );
}

/** Lines in which nothing differs, put aside until somebody wants to see them. */
function Folded({ rows, columns, language, numbers }: { rows: readonly SideRow[] } & Omit<SideRowsProps, "parts">) {
  const [shown, setShown] = useState<number>(0);
  const left: number = rows.length - shown;
  return (
    <>
      {rows.slice(0, shown).map((row, index) => (
        <Row key={index} row={row} columns={columns} language={language} numbers={numbers} />
      ))}
      {left > 0 && <FoldButton count={left} onClick={() => setShown(shown + MORE_ROWS)} />}
    </>
  );
}

export function FoldButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="flex h-8 w-full items-center gap-3 px-4 font-sans text-sm text-fg-muted transition-colors hover:bg-hover hover:text-fg">
      <span aria-hidden className="rg-gap w-9 shrink-0" />
      {count.toLocaleString("en")} unchanged line{count === 1 ? "" : "s"}
    </button>
  );
}

const Row = memo(function Row({ row, columns, language, numbers }: { row: SideRow } & Omit<SideRowsProps, "parts">) {
  const hasBase: boolean = columns.some((column) => column.side === "base" && column.cell === 0);
  return (
    <div className="grid divide-x divide-divider" style={columnsStyle(columns.length)}>
      {columns.map((column) => (
        <Cell
          key={column.side}
          line={row.cells[column.cell] ?? null}
          // The text it is compared with has a line here, and this side does not.
          gone={hasBase && column.cell > 0 && row.cells[0]?.changed === true && row.cells[column.cell] === null}
          column={column}
          language={language}
          numbers={numbers}
        />
      ))}
    </div>
  );
});

function Cell({ line, gone, column, language, numbers }: { line: SideLine | null; gone: boolean; column: SideColumn; language: Language | null; numbers: boolean }) {
  const faded: string = column.faded === true ? "opacity-50" : "";
  if (line === null) return <div data-side={gone ? column.side : undefined} data-gone={gone || undefined} className={`rg-line ${faded}`} />;
  const tokens = tokensOfLine(column.lines, line.number - 1, language);
  const { text, words } = line;
  return (
    <div data-side={line.changed ? column.side : undefined} className={`rg-line ${faded}`}>
      {numbers && <span className="rg-line-number">{line.number}</span>}
      <span data-selectable className="rg-line-text pl-3.5">
        {words === null || words.start === words.end ? (
          pieces(text, tokens, 0, text.length)
        ) : (
          <>
            {pieces(text, tokens, 0, words.start)}
            <span className="rg-line-word">{pieces(text, tokens, words.start, words.end)}</span>
            {pieces(text, tokens, words.end, text.length)}
          </>
        )}
      </span>
    </div>
  );
}

/** Names above the columns, each with a piece of its line. */
export function SideHeads({ sides }: { sides: ReadonlyArray<{ side: SideName; label: string }> }) {
  return (
    <div className="grid" style={columnsStyle(sides.length)}>
      {sides.map(({ side, label }) => (
        <p key={side} className="flex min-w-0 items-center gap-2 py-2 pr-4 pl-1">
          <span aria-hidden className={`h-1 w-4 shrink-0 ${side === "ours" ? "bg-ours" : side === "theirs" ? "bg-theirs" : "bg-fg-muted"}`} />
          <span className={`shrink-0 font-bold ${side === "ours" ? "text-ours" : side === "theirs" ? "text-theirs" : "text-fg-secondary"}`}>{SIDE_NAMES[side]}</span>
          <span title={label} className="min-w-0 truncate text-fg-secondary">
            {label}
          </span>
        </p>
      ))}
    </div>
  );
}

export const SIDE_NAMES: Record<SideName, string> = { ours: "Ours", base: "Before", theirs: "Theirs" };
