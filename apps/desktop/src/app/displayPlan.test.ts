import { beforeEach, describe, expect, it, vi } from "vitest";
import { planDisplay, readingWidth, type Reading } from "./displayPlan";

beforeEach(() => void vi.stubGlobal("devicePixelRatio", 1));

const numbers: Reading[] = [
  { label: "to pull", value: "3", tone: "pull" },
  { label: "to push", value: "2", tone: "push" },
];

describe("what fits on the display", () => {
  it("shows everything in a window of the usual size", () => {
    expect(planDisplay(694, "main", numbers)).toEqual({ letters: "large", meter: true });
    expect(planDisplay(694, "feature/settlements", numbers)).toEqual({ letters: "small", meter: true });
  });

  it("gives up the meter before a part of the name of the branch", () => {
    expect(planDisplay(694, "feature/settlement-attempts-over-http", numbers)).toEqual({ letters: "small", meter: false });
    expect(planDisplay(420, "main", numbers)).toEqual({ letters: "large", meter: false });
    expect(planDisplay(420, "release/1.3", numbers)).toEqual({ letters: "small", meter: false });
  });

  it("knows how much room a number takes", () => {
    expect(readingWidth({ label: "to pull", value: "3", tone: "pull" })).toBe(56);
    expect(readingWidth({ label: "to pull", value: "128", tone: "pull" })).toBe(96);
    // Beyond four letters they are half as large.
    expect(readingWidth({ label: "to pull", value: "1,280", tone: "pull" })).toBe(80);
  });
});
