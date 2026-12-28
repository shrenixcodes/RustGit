import { describe, expect, it } from "vitest";
import { describeRestored, describeStash, stashLabel } from "./StashesView";
import type { StatusSnapshot } from "../../services/types";

const status = {} as StatusSnapshot;

describe("stash texts", () => {
  it("calls a stash what Git calls it", () => {
    expect(stashLabel({ index: 2, oid: "x", message: "m", createdAt: 0 })).toBe("stash@{2}");
  });

  it("takes the title and the branch out of Git's message", () => {
    expect(describeStash("On main: try the new parser")).toEqual({ title: "try the new parser", branch: "main" });
    expect(describeStash("WIP on feature/x: 1a2b3c4 Read the config")).toEqual({ title: "Changes on top of “Read the config”", branch: "feature/x" });
    expect(describeStash("made by another tool")).toEqual({ title: "made by another tool", branch: null });
  });

  it("says what became of the changes and of the stash", () => {
    expect(describeRestored({ outcome: "conflicts", conflicted: ["a", "b"], reason: null, status }, true)).toBe("The stash is back, but 2 files have conflicts. It also stays in the list.");
    expect(describeRestored({ outcome: "completed", conflicted: [], reason: null, status }, true)).toBe("The stashed changes are back.");
    expect(describeRestored({ outcome: "completed", conflicted: [], reason: null, status }, false)).toBe("The stashed changes are back. They also stay in the stash.");
  });

  it("says when a stash was kept because of what was staged in it", () => {
    const result = { outcome: "completed", conflicted: [], reason: "What was staged in it is not staged again.", status } as const;
    expect(describeRestored({ ...result, conflicted: [] }, true)).toMatch(/not staged again\. The stash stays in the list/);
    // It was to stay anyway.
    expect(describeRestored({ ...result, conflicted: [] }, false)).toBe("The stashed changes are back. They also stay in the stash.");
  });
});
