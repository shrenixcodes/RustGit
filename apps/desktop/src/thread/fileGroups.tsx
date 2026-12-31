import { splitPath } from "../features/changes/changeLabels";

/** Files of one folder, under its name. */
export interface FileGroup<T> {
  /** Empty for files at the top. */
  directory: string;
  files: T[];
}

/** Files by folder. Git sorts by the whole path, where what is in a folder can come between its files; here a folder comes once. */
export function groupByFolder<T extends { path: string }>(files: readonly T[]): FileGroup<T>[] {
  const groups: Map<string, FileGroup<T>> = new Map();
  for (const file of files) {
    const { directory } = splitPath(file.path);
    const group: FileGroup<T> | undefined = groups.get(directory);
    if (group === undefined) groups.set(directory, { directory, files: [file] });
    else group.files.push(file);
  }
  return [...groups.values()];
}

export type Square = "add" | "del" | "off";
const SQUARES = 5;

/** Five squares: how much changed, up to five lines, and how much of it is new. What there is at all has at least one. */
export function squaresFor(added: number, removed: number): Square[] {
  const total: number = added + removed;
  const lit: number = Math.min(SQUARES, total);
  const share: number = total === 0 ? 0 : Math.round((added / total) * lit);
  const green: number = added === 0 ? 0 : Math.min(removed === 0 ? lit : lit - 1, Math.max(1, share));
  return Array.from({ length: SQUARES }, (_, index) => (index < green ? "add" : index < lit ? "del" : "off"));
}

const COLOR: Record<Square, string> = { add: "var(--rg-diff-add-mark)", del: "var(--rg-diff-del-mark)", off: "color-mix(in srgb, currentColor 20%, transparent)" };

/** Directory heading truncated from the left so the deepest folder name stays visible. */
export function FolderLabel({ directory, className = "" }: { directory: string; className?: string }) {
  return (
    <p aria-hidden title={directory} dir="rtl" className={`truncate text-left text-sm leading-[22px] text-fg-muted ${className}`}>
      <bdi dir="ltr">{directory}</bdi>
    </p>
  );
}

/** One box with four shadows: five squares without five elements. */
export function Squares({ added, removed }: { added: number; removed: number }) {
  const [first = "off", ...rest] = squaresFor(added, removed);
  return <span aria-hidden className="mr-9 size-1.75 shrink-0" style={{ background: COLOR[first], boxShadow: rest.map((square, index) => `${(index + 1) * 9}px 0 ${COLOR[square]}`).join(", ") }} />;
}

const lines = (count: number): string => `${count.toLocaleString("en")} ${count === 1 ? "line" : "lines"}`;

/** "4 files: 65 lines added, 3 removed" */
export function describeFiles(files: ReadonlyArray<{ additions?: number | null | undefined; deletions?: number | null | undefined }>): string {
  if (files.length === 0) return "No files changed";
  const count: string = files.length === 1 ? "1 file" : `${files.length.toLocaleString("en")} files`;
  const added: number = files.reduce((sum, file) => sum + (file.additions ?? 0), 0);
  const removed: number = files.reduce((sum, file) => sum + (file.deletions ?? 0), 0);
  if (added === 0 && removed === 0) return `${count} changed`;
  const what: string = added === 0 ? `${lines(removed)} removed` : removed === 0 ? `${lines(added)} added` : `${lines(added)} added, ${removed.toLocaleString("en")} removed`;
  return `${count}: ${what}`;
}
