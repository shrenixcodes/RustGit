import { themeTitleBar } from "../services/window";
import { withoutTransitions } from "./motion";

export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

const DARK_QUERY: string = "(prefers-color-scheme: dark)";

export function isThemePreference(value: unknown): value is ThemePreference {
  return value === "system" || value === "light" || value === "dark";
}

export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "system") {
    return systemPrefersDark ? "dark" : "light";
  }
  return preference;
}

const STORED_THEME: string = "rustgit.theme";

/** The theme of the last session. Settings are read from the backend, which takes longer than the first frame. */
export function rememberedTheme(): ThemePreference {
  const stored: string | null = localStorage.getItem(STORED_THEME);
  return isThemePreference(stored) ? stored : "dark";
}

/** The theme for the first frame, before React renders. */
export function initialTheme(): ResolvedTheme {
  return resolveTheme(rememberedTheme(), window.matchMedia(DARK_QUERY).matches);
}

/**
 * Applies the theme to the document root. For "system" it follows OS changes
 * until the returned cleanup function is called.
 */
export function applyTheme(preference: ThemePreference, root: HTMLElement = document.documentElement): () => void {
  const media: MediaQueryList = window.matchMedia(DARK_QUERY);
  const update = (): void => {
    withoutTransitions(root, () => {
      root.dataset.theme = resolveTheme(preference, media.matches);
    });
  };
  update();
  themeTitleBar(preference);
  localStorage.setItem(STORED_THEME, preference);

  if (preference !== "system") {
    return () => {};
  }
  media.addEventListener("change", update);
  return () => media.removeEventListener("change", update);
}
