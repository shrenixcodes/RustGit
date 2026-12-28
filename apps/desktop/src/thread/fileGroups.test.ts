import { describe, expect, it } from "vitest";
import { describeFiles, groupByFolder, squaresFor } from "./fileGroups";

describe("files of a commit", () => {
  it("lists every folder once, in the order in which they come", () => {
    const paths = ["README.md", "src/app.ts", "src/http/routes.ts", "src/main.ts", "test/app.test.ts"].map((path) => ({ path }));
    expect(groupByFolder(paths).map((group) => [group.directory, group.files.map((file) => file.path)])).toEqual([
      ["", ["README.md"]],
      ["src", ["src/app.ts", "src/main.ts"]],
      ["src/http", ["src/http/routes.ts"]],
      ["test", ["test/app.test.ts"]],
    ]);
  });

  it("shows with five squares how much changed and how much of it is new", () => {
    const drawn = (added: number, removed: number): string => squaresFor(added, removed).map((square) => ({ add: "+", del: "-", off: "." })[square]).join("");
    expect(drawn(0, 0)).toBe(".....");
    expect(drawn(1, 0)).toBe("+....");
    expect(drawn(0, 2)).toBe("--...");
    expect(drawn(1, 1)).toBe("+-...");
    expect(drawn(40, 0)).toBe("+++++");
    expect(drawn(0, 40)).toBe("-----");
    expect(drawn(9, 3)).toBe("++++-");
    // The smaller side is never left out.
    expect(drawn(1000, 1)).toBe("++++-");
    expect(drawn(1, 1000)).toBe("+----");
  });

  it("says how much that is", () => {
    expect(describeFiles([])).toBe("No files changed");
    expect(describeFiles([{ additions: 9, deletions: 3 }])).toBe("1 file: 9 lines added, 3 removed");
    expect(describeFiles([{ additions: 1, deletions: 0 }, { additions: 0, deletions: 0 }])).toBe("2 files: 1 line added");
    expect(describeFiles([{ additions: 0, deletions: 1200 }, { additions: null, deletions: null }])).toBe("2 files: 1,200 lines removed");
    expect(describeFiles([{}, {}])).toBe("2 files changed");
  });
});
