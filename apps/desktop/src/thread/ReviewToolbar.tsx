import { Button } from "../components/Button";
import { Checkbox } from "../components/Checkbox";
import { DiffLayoutChoice } from "./DiffLayoutChoice";

/** Opening all files at once is offered up to this many: every one of them is a diff to read. */
const OPEN_ALL_LIMIT = 100;

interface ReviewToolbarProps {
  visibleCount: number;
  readableCount: number;
  toStage: number;
  stagedFiles: number;
  allOpen: boolean;
  ignoreWhitespace: boolean;
  onStageAll: () => void;
  onUnstageAll: () => void;
  onToggleAll: () => void;
  onIgnoreWhitespaceChange: (checked: boolean) => void;
}

/** Action bar above the uncommitted diff list: bulk staging, expand/collapse, whitespace toggle, and layout switch. */
export function ReviewToolbar({
  visibleCount,
  readableCount,
  toStage,
  stagedFiles,
  allOpen,
  ignoreWhitespace,
  onStageAll,
  onUnstageAll,
  onToggleAll,
  onIgnoreWhitespaceChange,
}: ReviewToolbarProps) {
  return (
    // As high as the field beside it.
    <div className="-ml-2 flex min-h-9 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 pr-16 pb-1 @max-[860px]/page:pr-4">
      <Button variant="text" disabled={toStage === 0} title="Stage every changed file" onClick={onStageAll}>
        Stage all
      </Button>
      {stagedFiles > 0 && (
        <Button variant="text" title="Take everything out of the next commit; the files stay as they are" onClick={onUnstageAll}>
          Unstage all
        </Button>
      )}
      <span className="ml-auto flex items-center gap-1">
        {(allOpen || visibleCount <= OPEN_ALL_LIMIT) && readableCount > 1 && (
          <Button variant="text" onClick={onToggleAll} className="@max-[860px]/page:hidden">
            {allOpen ? "Close all" : "Open all"}
          </Button>
        )}
        <Checkbox checked={ignoreWhitespace} onChange={onIgnoreWhitespaceChange} title="Only for reading: parts of a file cannot be staged meanwhile" className="mr-3 ml-1 text-fg-secondary">
          Ignore whitespace
        </Checkbox>
        <DiffLayoutChoice />
      </span>
    </div>
  );
}
