import type { ReactNode } from "react";
import { Button } from "../components/Button";
import type { ConflictSide } from "../services/types";
import { Foot, Head, type ConflictPartProps } from "./ConflictResolver";

function formatSize(bytes: number): string {
  if (bytes < 1000) return `${bytes} byte${bytes === 1 ? "" : "s"}`;
  const units: readonly string[] = ["KB", "MB", "GB"];
  let value: number = bytes / 1000;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

/** Its content cannot be shown, so one version is taken as it is. */
export function ConflictOpaqueFile({ path, versions, busy, back, problem, submit }: ConflictPartProps) {
  const take = (side: ConflictSide, size: number, label: string): ReactNode => (
    <div className="flex items-center gap-3 rounded-lg bg-fill py-2 pr-2 pl-3">
      <span aria-hidden className={`h-1 w-4 shrink-0 ${side === "ours" ? "bg-ours" : "bg-theirs"}`} />
      <span className="min-w-0 flex-1 truncate" title={label}>
        <strong className="font-bold">{side === "ours" ? "Ours" : "Theirs"}</strong> <span className="text-fg-secondary">{label}</span>
      </span>
      <span className="rg-figures shrink-0 text-fg-muted">{formatSize(size)}</span>
      <Button disabled={busy} onClick={() => void submit({ kind: side }, `${path} is resolved with ${side}.`, versions.workingId)}>
        Take {side}
      </Button>
    </div>
  );
  return (
    <>
      <Head path={path} back={back} />
      <div className="min-h-0 flex-1 overflow-y-auto pr-5 pb-4 pl-8">
        <p className="pb-3">
          {versions.binary ? "This is a binary file: its two versions cannot be merged line by line. Take one of them." : "This file is too large to be shown here. Take one of its versions, or merge it in another program."}
        </p>
        <div className="max-w-[640px] space-y-2">
          {take("ours", versions.oursSize as number, versions.oursLabel)}
          {take("theirs", versions.theirsSize as number, versions.theirsLabel)}
        </div>
      </div>
      <Foot problem={problem}>
        <Button disabled={busy} onClick={() => void submit({ kind: "on_disk" }, `${path} is resolved.`, versions.workingId)}>
          Use the file as it is on disk
        </Button>
        <span className="text-fg-muted">For a version that you merged in another program.</span>
      </Foot>
    </>
  );
}
