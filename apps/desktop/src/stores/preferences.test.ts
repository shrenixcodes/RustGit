import { beforeEach, describe, expect, it } from "vitest";
import { PANEL_LIMITS, SCALES, applyPreferences, clampSize, rowHeightFor, usePreferences } from "./preferences";

beforeEach(() => {
  localStorage.clear();
  usePreferences.setState({ personality: "quiet", zoom: "thread", scale: 1 });
});

describe("preferences", () => {
  it("clamps panel sizes to their limits", () => {
    expect(clampSize("activity", 10)).toBe(PANEL_LIMITS.activity.min);
    expect(clampSize("activity", 9999)).toBe(PANEL_LIMITS.activity.max);
    expect(clampSize("activity", 300.6)).toBe(301);
  });

  it("persists the distance and personality", () => {
    usePreferences.getState().setZoom("map");
    usePreferences.getState().togglePersonality();
    const stored = JSON.parse(localStorage.getItem("rustgit.preferences") ?? "{}") as {
      state: { zoom: string; personality: string };
    };
    expect(stored.state.zoom).toBe("map");
    expect(stored.state.personality).toBe("deep");
  });

  it("migrates the old density setting to a personality", async () => {
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: { density: "compact" }, version: 1 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().personality).toBe("deep");
  });

  it("re-validates corrupted stored values on rehydration", async () => {
    localStorage.setItem(
      "rustgit.preferences",
      JSON.stringify({ state: { sizes: { activity: "tall" }, personality: "loud", zoom: "galaxy", graph: "cubes" }, version: 3 }),
    );
    await usePreferences.persist.rehydrate();
    const state = usePreferences.getState();
    expect(state.sizes.activity).toBe(PANEL_LIMITS.activity.initial);
    expect(state.personality).toBe("quiet");
    expect(state.zoom).toBe("thread");
    expect(state.graph).toBe("atlas");
  });

  it("keeps the plain lines for those who chose them", async () => {
    usePreferences.getState().setGraph("lines");
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().graph).toBe("lines");
    usePreferences.getState().setGraph("atlas");
  });

  it("maps personality to row height and mirrors it onto the root element", () => {
    expect(rowHeightFor("quiet")).toBe(34);
    expect(rowHeightFor("deep")).toBe(28);
    const root: HTMLElement = document.createElement("html");
    applyPreferences({ personality: "deep", motion: "reduce" }, root);
    expect(root.dataset.workspace).toBe("deep");
    expect(root.dataset.motion).toBe("reduce");
    applyPreferences({ personality: "quiet", motion: "full" }, root);
    expect(root.dataset.workspace).toBe("quiet");
    expect(root.dataset.motion).toBe("full");
  });

  it("steps through the sizes and stops at both ends", () => {
    const { stepScale } = usePreferences.getState();
    stepScale(1);
    expect(usePreferences.getState().scale).toBe(1.1);
    for (const _ of SCALES) stepScale(1);
    expect(usePreferences.getState().scale).toBe(SCALES.at(-1));
    for (const _ of SCALES) stepScale(-1);
    expect(usePreferences.getState().scale).toBe(SCALES[0]);
  });

  it("keeps a stored size only if it is one of the known ones", async () => {
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: { scale: 1.25 }, version: 3 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().scale).toBe(1.25);
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: { scale: 40 }, version: 3 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().scale).toBe(1);
  });

  it("ignores invalid values passed to setScale", () => {
    usePreferences.getState().setScale(1.25);
    expect(usePreferences.getState().scale).toBe(1.25);
    usePreferences.getState().setScale(99);
    expect(usePreferences.getState().scale).toBe(1.25);
  });

  it("handles non-object persisted state safely during migration", async () => {
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: null, version: 1 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().personality).toBe("quiet");
  });

  it("fetches automatically unless it was turned off", async () => {
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: {}, version: 3 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().autoFetch).toBe(true);
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: { autoFetch: false }, version: 3 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().autoFetch).toBe(false);
  });

  it("follows the system motion setting unless one was chosen", async () => {
    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: {}, version: 3 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().motion).toBe("system");
  });

  it("persists and restores the full motion setting", async () => {
    usePreferences.getState().setMotion("full");
    const stored = JSON.parse(localStorage.getItem("rustgit.preferences") ?? "{}") as {
      state: { motion: string };
    };
    expect(stored.state.motion).toBe("full");

    localStorage.setItem("rustgit.preferences", JSON.stringify({ state: { motion: "full" }, version: 3 }));
    await usePreferences.persist.rehydrate();
    expect(usePreferences.getState().motion).toBe("full");
  });
});
