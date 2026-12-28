import { useEffect, useRef, type MouseEvent } from "react";
import { isPartiallyStaged } from "../features/changes/changeLabels";
import type { FileStatus } from "../services/types";

export type StageState = "staged" | "partly" | "not";

export const stageState = (file: FileStatus): StageState => (isPartiallyStaged(file) ? "partly" : file.staged !== null ? "staged" : "not");

/** Ticked when everything in the file is staged, a dash when only a part is. */
export function StageBox({ state, title, path, onClick }: { state: StageState; title: string; path: string; onClick: (event: MouseEvent) => void }) {
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current !== null) box.current.indeterminate = state === "partly";
  }, [state]);
  return (
    <label title={title} onClick={(event) => event.stopPropagation()} className="flex size-7 shrink-0 items-center justify-center">
      <input ref={box} type="checkbox" readOnly tabIndex={-1} aria-label={`${title} ${path}`} checked={state === "staged"} onClick={onClick} className="size-4" />
    </label>
  );
}
