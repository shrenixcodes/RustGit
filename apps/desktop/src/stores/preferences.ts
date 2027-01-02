import { withoutTransitions } from "../styles/motion";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

/**
 * UI-only preferences (workspace personality, motion, thread distance).
 * Repository data and the theme live in the backend settings store; these
 * never leave the webview.
 */

/** Quiet: spacious, for daily work. Deep: darker and denser, for history and investigation. */
export type Personality = "quiet" | "deep";
export type MotionPreference = "system" | "reduce" | "full";
/** How far the thread is seen from: every commit, or only branch heads, forks and merges. */
export type Zoom = "thread" | "map";
/** How the history is drawn: as a journey in pixels from the sea to the stars, or as plain lines. */
export type GraphStyle = "atlas" | "lines";
/** How Pull integrates the upstream (the backend's PullMode). */
export type PullPreference = "ff_only" | "merge" | "rebase";
/** How somebody usually names the repository to clone. */
export type CloneSource = "address" | "github";

/** How large text and everything else is drawn. */
export const SCALES: readonly number[] = [0.9, 1, 1.1, 1.25, 1.5];

interface PanelLimits {
  min: number;
  max: number;
  initial: number;
}

export const PANEL_LIMITS = {
  activity: { min: 120, max: 480, initial: 220 },
} as const satisfies Record<string, PanelLimits>;

export type PanelId = keyof typeof PANEL_LIMITS;

/** Row height of the thread for a personality (`--rg-row` in tokens.css). */
export function rowHeightFor(personality: Personality): number {
  return personality === "deep" ? 28 : 34;
}

/** How much taller the first row is, where the next commit is written. */
export function leadFor(personality: Personality): number {
  return personality === "deep" ? 14 : 18;
}

/** Height of a line of code (`--rg-line` in tokens.css). */
export function lineHeightFor(personality: Personality): number {
  return personality === "deep" ? 20 : 24;
}

interface PreferencesState {
  personality: Personality;
  motion: MotionPreference;
  zoom: Zoom;
  graph: GraphStyle;
  pullMode: PullPreference;
  activityOpen: boolean;
  /** One of SCALES. */
  scale: number;
  /** Fetch the open repository's remotes in the background every few minutes. */
  autoFetch: boolean;
  cloneSource: CloneSource;
  /** Where the last repository was cloned or created; empty before that. */
  parentFolder: string;
  sizes: Record<PanelId, number>;
  setAutoFetch: (autoFetch: boolean) => void;
  setCloneSource: (source: CloneSource) => void;
  setParentFolder: (path: string) => void;
  setScale: (scale: number) => void;
  /** To the next larger or smaller size. */
  stepScale: (step: 1 | -1) => void;
  setPersonality: (personality: Personality) => void;
  togglePersonality: () => void;
  setMotion: (motion: MotionPreference) => void;
  setZoom: (zoom: Zoom) => void;
  setGraph: (graph: GraphStyle) => void;
  setPullMode: (mode: PullPreference) => void;
  setActivityOpen: (open: boolean) => void;
  setSize: (panel: PanelId, size: number) => void;
  resetSize: (panel: PanelId) => void;
}

export function clampSize(panel: PanelId, size: number): number {
  const limits: PanelLimits = PANEL_LIMITS[panel];
  return Math.round(Math.min(limits.max, Math.max(limits.min, size)));
}

export const usePreferences = create<PreferencesState>()(
  persist(
    (set) => ({
      personality: "quiet",
      // Follow the OS reduce-motion setting until the user picks otherwise.
      motion: "system",
      zoom: "thread",
      graph: "atlas",
      pullMode: "ff_only",
      activityOpen: false,
      scale: 1,
      autoFetch: true,
      cloneSource: "address",
      parentFolder: "",
      sizes: { activity: PANEL_LIMITS.activity.initial },
      setAutoFetch: (autoFetch: boolean) => set({ autoFetch }),
      setCloneSource: (cloneSource: CloneSource) => set({ cloneSource }),
      setParentFolder: (parentFolder: string) => set({ parentFolder }),
      setScale: (scale: number) => {
        if (SCALES.includes(scale)) set({ scale });
      },
      stepScale: (step: 1 | -1) => set((state) => ({ scale: SCALES[SCALES.indexOf(state.scale) + step] ?? state.scale })),
      setPersonality: (personality: Personality) => set({ personality }),
      togglePersonality: () => set((state) => ({ personality: state.personality === "quiet" ? "deep" : "quiet" })),
      setMotion: (motion: MotionPreference) => set({ motion }),
      setZoom: (zoom: Zoom) => set({ zoom }),
      setGraph: (graph: GraphStyle) => set({ graph }),
      setPullMode: (pullMode: PullPreference) => set({ pullMode }),
      setActivityOpen: (activityOpen: boolean) => set({ activityOpen }),
      setSize: (panel: PanelId, size: number) =>
        set((state) => ({ sizes: { ...state.sizes, [panel]: clampSize(panel, size) } })),
      resetSize: (panel: PanelId) =>
        set((state) => ({ sizes: { ...state.sizes, [panel]: PANEL_LIMITS[panel].initial } })),
    }),
    {
      name: "rustgit.preferences",
      // v2 replaced density with the personality; v3 is the thread model.
      version: 3,
      storage: createJSONStorage(() => localStorage),
      migrate: (persisted: unknown) => {
        if (typeof persisted !== "object" || persisted === null || Array.isArray(persisted)) {
          return { personality: "quiet" };
        }
        const old = persisted as { density?: unknown; personality?: unknown };
        const personality: unknown = old.personality ?? (old.density === "compact" ? "deep" : "quiet");
        return { ...old, personality };
      },
      partialize: (state) => ({
        personality: state.personality,
        motion: state.motion,
        zoom: state.zoom,
        graph: state.graph,
        pullMode: state.pullMode,
        activityOpen: state.activityOpen,
        scale: state.scale,
        autoFetch: state.autoFetch,
        cloneSource: state.cloneSource,
        parentFolder: state.parentFolder,
        sizes: state.sizes,
      }),
      // Stored values are validated so corrupted or outdated data cannot break the layout.
      merge: (persisted, current) => {
        const stored = (persisted ?? {}) as Partial<Record<keyof PreferencesState, unknown>> & {
          sizes?: Record<string, unknown>;
        };
        const activity: unknown = stored.sizes?.activity;
        return {
          ...current,
          personality: stored.personality === "deep" ? "deep" : "quiet",
          motion: stored.motion === "reduce" ? "reduce" : stored.motion === "full" ? "full" : "system",
          zoom: stored.zoom === "map" ? "map" : "thread",
          graph: stored.graph === "lines" ? "lines" : "atlas",
          pullMode: stored.pullMode === "merge" || stored.pullMode === "rebase" ? stored.pullMode : "ff_only",
          activityOpen: stored.activityOpen === true,
          scale: SCALES.find((scale) => scale === stored.scale) ?? 1,
          // On unless turned off (older stored preferences have no value).
          autoFetch: stored.autoFetch !== false,
          cloneSource: stored.cloneSource === "github" ? "github" : "address",
          parentFolder: typeof stored.parentFolder === "string" ? stored.parentFolder : "",
          sizes: {
            activity:
              typeof activity === "number" && Number.isFinite(activity)
                ? clampSize("activity", activity)
                : PANEL_LIMITS.activity.initial,
          },
        };
      },
    },
  ),
);

/** Mirrors personality and motion onto the document root for CSS. */
export function applyPreferences(state: Pick<PreferencesState, "personality" | "motion">, root: HTMLElement): void {
  withoutTransitions(root, () => {
    root.dataset.workspace = state.personality;
    root.dataset.motion = state.motion;
  });
}
