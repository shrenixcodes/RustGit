import { afterEach, describe, expect, it, vi } from "vitest";
import { followPixels, pixelSize, pixelWidth } from "./pixels";

afterEach(() => vi.unstubAllGlobals());

describe("letters of the display", () => {
  it.each([0.9, 1, 1.1, 1.25, 1.35, 1.5, 1.75, 2, 2.25, 3])("has dots of whole pixels at a scale of %s", (ratio) => {
    for (const wanted of [1, 2] as const) {
      const dot: number = (pixelSize(wanted, ratio) * ratio * 38) / 1000;
      expect(Math.abs(dot - Math.round(dot))).toBeLessThan(1e-9);
      expect(dot).toBeGreaterThan(0.99);
    }
    // The large letters are always larger than the small ones, and never more than three times.
    const factor: number = pixelSize(2, ratio) / pixelSize(1, ratio);
    expect(factor).toBeGreaterThan(1.4);
    expect(factor).toBeLessThanOrEqual(3);
  });

  it("knows how wide a name is", () => {
    expect([pixelWidth("main", 2, 1), pixelWidth("main", 1, 1), pixelWidth("main", 2, 1.25)]).toEqual([128, 64, 4 * 16 * (2 / 1.25)].map((width) => expect.closeTo(width, 6)));
  });

  it("follows the window to another screen", () => {
    const listeners: Array<() => void> = [];
    vi.stubGlobal("matchMedia", () => ({ addEventListener: (_: string, listener: () => void) => listeners.push(listener), removeEventListener: (_: string, listener: () => void) => listeners.splice(listeners.indexOf(listener), 1) }));
    vi.stubGlobal("devicePixelRatio", 1);
    const root: HTMLElement = document.createElement("div");
    const stop = followPixels(root);
    expect(root.style.getPropertyValue("--rg-pixel-large")).toBe("52.6316px");
    vi.stubGlobal("devicePixelRatio", 1.5);
    listeners[0]?.();
    expect([root.style.getPropertyValue("--rg-pixel"), root.style.getPropertyValue("--rg-pixel-large")]).toEqual(["17.5439px", "52.6316px"]);
    expect(listeners).toHaveLength(1);
    stop();
    expect(listeners).toHaveLength(0);
  });
});
