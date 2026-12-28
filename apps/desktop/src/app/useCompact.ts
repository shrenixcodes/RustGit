import { useSyncExternalStore } from "react";
import { usePreferences } from "../stores/preferences";

/** In a window this low or narrow the device would take too much of it. */
const SMALL = "(max-height: 679px), (max-width: 859px)";

function subscribe(onChange: () => void): () => void {
  const query: MediaQueryList | undefined = window.matchMedia?.(SMALL);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

/** Whether the header is one line: in a small window, and in the deep workspace, where the history has the room. */
export function useCompact(): boolean {
  const small: boolean = useSyncExternalStore(subscribe, () => window.matchMedia?.(SMALL).matches === true);
  return usePreferences((state) => state.personality === "deep") || small;
}
