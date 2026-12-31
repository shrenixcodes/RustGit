import { useCallback } from "react";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import type { IpcError } from "../../services/ipc";
import type { FileDiff } from "../../services/types";
import { ChangedFiles, type ChangedFile } from "../../thread/ChangedFiles";
import { ReadOnlyDiff } from "../../thread/ReadOnlyDiff";

export interface DiffQueryConfig {
  queryKey: readonly unknown[];
  queryFn: () => Promise<FileDiff>;
  staleTime?: number;
  gcTime?: number;
}

interface DiffPreviewProps {
  files: readonly ChangedFile[];
  /** Builds the React Query definition for a single file diff. */
  diffQuery: (file: ChangedFile) => DiffQueryConfig;
  /** Negative margin classes extending the diff frame to the container edge. */
  edgeClassName?: string;
}

/** Displays changed files alongside their read-only diffs extending to the container edges. */
export function DiffPreview({ files, diffQuery, edgeClassName = "-mr-16 -ml-8" }: DiffPreviewProps) {
  const diff = useCallback(
    (file: ChangedFile, height: number) => <DiffPreviewPane file={file} height={height} diffQuery={diffQuery} />,
    [diffQuery],
  );
  return (
    <div className={edgeClassName}>
      <ChangedFiles files={files} diff={diff} />
    </div>
  );
}

function DiffPreviewPane({
  file,
  height,
  diffQuery,
}: {
  file: ChangedFile;
  height: number;
  diffQuery: (file: ChangedFile) => DiffQueryConfig;
}) {
  const result: UseQueryResult<FileDiff, IpcError> = useQuery<FileDiff, IpcError>(diffQuery(file));
  return <ReadOnlyDiff diff={result} height={height} />;
}
