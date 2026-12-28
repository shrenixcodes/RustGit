import { Search } from "lucide-react";
import { useRepositoryStatus } from "../services/queries";
import { usePreferences } from "../stores/preferences";
import { useUi } from "../stores/ui";
import { useWorkspace } from "../stores/workspace";
import { focusThread } from "../thread/focusThread";
import { Display, StartDisplay } from "./Display";
import { Keys, StartKeys } from "./Keys";
import { MoreMenu } from "./MoreMenu";
import { SmallKey } from "./SmallKey";
import { useCompact } from "./useCompact";

/**
 * The device at the top: a display with where you are and how it stands, and
 * the keys for what one does all day. In a small window and in the deep
 * workspace it is one line. `reopening` is the repository that is about to be
 * open.
 */
export function TopBar({ reopening = null }: { reopening?: string | null }) {
  const repositoryId: number | null = useWorkspace((state) => state.activeRepositoryId);
  const status = useRepositoryStatus(repositoryId);
  const compact: boolean = useCompact();
  // What was read before the folder went away says nothing any more.
  const missing: boolean = status.error?.kind === "invalid_path";
  const snapshot = repositoryId === null || missing ? undefined : status.data;

  return (
    <header aria-label="Repository" className={`relative z-30 flex shrink-0 select-none ${compact ? "gap-2.5 px-3.5 py-3" : "gap-3 px-4 py-3.5"}`}>
      {repositoryId === null ? <StartDisplay reopening={reopening} compact={compact} /> : <Display repositoryId={repositoryId} snapshot={snapshot} missing={missing} compact={compact} />}
      <div className={`flex shrink-0 ${compact ? "gap-2" : "flex-col justify-between"}`}>
        {repositoryId !== null && (
          <>
            <SearchKey compact={compact} />
            <MapKey compact={compact} />
          </>
        )}
        <MoreMenu repositoryId={repositoryId} branch={snapshot?.branch} compact={compact} />
      </div>
      {repositoryId === null ? <StartKeys compact={compact} /> : <Keys key={repositoryId} repositoryId={repositoryId} snapshot={snapshot} compact={compact} />}
    </header>
  );
}

function SearchKey({ compact }: { compact: boolean }) {
  const open: boolean = useUi((state) => state.searchOpen || state.search !== "");
  const { requestSearchFocus, closeSearch } = useUi.getState();
  return (
    <SmallKey
      label="Search commits"
      shortcut="Mod+F"
      compact={compact}
      pressed={open}
      onClick={() => {
        if (!open) return requestSearchFocus();
        closeSearch();
        focusThread();
      }}
    >
      <Search aria-hidden strokeWidth={2} className="size-4" />
    </SmallKey>
  );
}

function MapKey({ compact }: { compact: boolean }) {
  const map: boolean = usePreferences((state) => state.zoom === "map");
  const setZoom = usePreferences((state) => state.setZoom);
  return (
    <SmallKey label="Map: branches, tags, forks and merges only" shortcut={map ? "Mod+1" : "Mod+2"} compact={compact} pressed={map} onClick={() => setZoom(map ? "thread" : "map")}>
      <svg aria-hidden viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" className="size-4">
        <circle cx={4} cy={3.5} r={1.7} />
        <circle cx={4} cy={12.5} r={1.7} />
        <circle cx={12} cy={8} r={1.7} />
        <path d="M4 5.3v5.4M5.6 4.2 10.5 7M5.6 11.8 10.5 9" />
      </svg>
    </SmallKey>
  );
}
