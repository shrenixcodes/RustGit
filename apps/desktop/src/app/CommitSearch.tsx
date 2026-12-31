import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { Kbd } from "../components/Kbd";
import { Popover } from "../components/Popover";
import { useUi } from "../stores/ui";
import { focusThread } from "../thread/focusThread";

const NARROWERS: ReadonlyArray<{ insert: string; example: string; text: string }> = [
  { insert: "author:", example: "author:ada", text: "by name or email address" },
  { insert: "since:", example: "since:2026-01-31", text: "on or after a day" },
  { insert: "until:", example: "until:2026-02-28", text: "on or before a day" },
  { insert: "branch:", example: "branch:main", text: "one branch, tag or commit" },
];

/** Finds commits in the whole history. What is looked for stands on the display, in the place of the numbers. */
export function CommitSearch({ compact = false }: { compact?: boolean }) {
  const search: string = useUi((state) => state.search);
  const setSearch = useUi((state) => state.setSearch);
  const closeSearch = useUi((state) => state.closeSearch);
  const setPaletteOpen = useUi((state) => state.setPaletteOpen);
  const request: number = useUi((state) => state.searchFocusRequest);
  const frame = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [hints, setHints] = useState<boolean>(false);

  // The field comes with the request for it. When it was there already, it has something in it.
  useEffect(() => {
    if (request === 0) return;
    input.current?.focus();
    input.current?.select();
  }, [request]);

  return (
    <div ref={frame} className={`flex min-w-0 flex-[2] ${compact ? "items-center gap-2" : "flex-col justify-between"}`}>
      <label htmlFor="rg-search" className={`rg-print ${compact ? "max-[900px]:hidden" : ""}`}>
        search commits
      </label>
      <div className={`flex w-full min-w-0 items-center gap-1 ${compact ? "" : "h-14"}`}>
      <input
        ref={input}
        id="rg-search"
        role="searchbox"
        aria-label="Search commits"
        aria-description="Words in the message, or a commit id. author:, since:, until: and branch: narrow it down. Enter goes to the commits."
        spellCheck={false}
        autoComplete="off"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onFocus={() => setHints(true)}
        onBlur={() => {
          setHints(false);
          // Nobody searches: the numbers come back.
          if (search === "" && document.hasFocus()) closeSearch();
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            closeSearch();
            focusThread();
          } else if (event.key === "Enter") {
            focusThread(search.trim() !== "");
          } else if (event.key === "ArrowDown") {
            // Keep search open while hints are visible so ArrowDown does not blur-close an empty field.
            if (!hints || search !== "") focusThread(search.trim() !== "");
          } else return;
          event.preventDefault();
        }}
        className="rg-pixel h-9 min-w-0 flex-1 border-b-2 border-screen-push bg-transparent text-screen-push caret-screen-now outline-none"
      />
        {search !== "" && (
          <button
            type="button"
            aria-label="Clear the search"
            title="Clear the search (Esc)"
            onClick={() => {
              closeSearch();
              focusThread();
            }}
            className="flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-screen-hover hover:text-screen-strong"
          >
            <X aria-hidden className="size-4" />
          </button>
        )}
      </div>
      {hints && search === "" && (
        <Popover anchor={frame} onClose={() => setHints(false)} className="w-[min(380px,calc(100vw-16px))]">
          {/* Keep keyboard focus inside the input when clicking anywhere in the hints popover. */}
          <div onMouseDown={(event) => event.preventDefault()} className="p-1.5">
            <p className="px-2.5 pt-1.5 pb-1 text-sm text-fg-muted">Words in the message, a commit id, or</p>
            {NARROWERS.map(({ insert, example, text }) => (
              <button
                key={insert}
                type="button"
                tabIndex={-1}
                onClick={() => setSearch(insert)}
                className="flex h-7.5 w-full items-center gap-3 rounded-lg px-2.5 text-left hover:bg-fill"
              >
                <span className="w-36 shrink-0 font-mono text-[0.93em]">{example}</span>
                <span className="truncate text-fg-muted">{text}</span>
              </button>
            ))}
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setPaletteOpen(true)}
              className="mt-1.5 flex h-8.5 w-full items-center gap-3 rounded-lg border-t border-divider px-2.5 text-left hover:bg-fill"
            >
              Commands, branches and repositories…
              <span className="ml-auto">
                <Kbd shortcut="Mod+K" plain />
              </span>
            </button>
          </div>
        </Popover>
      )}
    </div>
  );
}
