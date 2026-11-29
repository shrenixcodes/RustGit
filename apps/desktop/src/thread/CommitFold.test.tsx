import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UseQueryResult } from "@tanstack/react-query";
import type { IpcError } from "../services/ipc";
import type { DiffLine, FileDiff } from "../services/types";
import { ReadOnlyDiff } from "./CommitFold";
import { renderWithClient } from "../test/renderWithClient";
import { useUi } from "../stores/ui";

function makeDiff(lineCount: number): UseQueryResult<FileDiff, IpcError> {
  const lines: DiffLine[] = Array.from({ length: lineCount }, (_, index) => ({
    kind: "add",
    content: `line-${index + 1}`,
    oldLine: null,
    newLine: index + 1,
    noNewlineAtEnd: false,
  }));
  return {
    data: {
      path: "big.ts",
      originalPath: null,
      side: "commit",
      status: "modified",
      binary: false,
      tooLarge: false,
      added: lineCount,
      deleted: 0,
      hunks: [{ header: `@@ -0,0 +1,${lineCount} @@`, oldStart: 0, oldLines: 0, newStart: 1, newLines: lineCount, lines }],
    },
    isPending: false,
    isError: false,
  } as unknown as UseQueryResult<FileDiff, IpcError>;
}

describe("ReadOnlyDiff", () => {
  beforeEach(() => useUi.setState({ reviewLayout: "unified" }));
  afterEach(() => cleanup());

  it("renders small diffs completely without a disclosure button", () => {
    renderWithClient(<ReadOnlyDiff diff={makeDiff(10)} />);
    expect(screen.getByText("line-1")).toBeTruthy();
    expect(screen.getByText("line-10")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more lines/i })).toBeNull();
  });

  it("reveals oversized inline diffs progressively to avoid synchronous DOM stalls", async () => {
    renderWithClient(<ReadOnlyDiff diff={makeDiff(650)} />);
    expect(screen.getByText("line-1")).toBeTruthy();
    expect(screen.queryByText("line-600")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /Show 401 more lines/i }));
    expect(screen.getByText("line-600")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /more lines/i })).toBeNull();
  });

  it("continues revealing lines beyond the former 5,000-row limit", () => {
    renderWithClient(<ReadOnlyDiff diff={makeDiff(5001)} />);
    for (let i = 0; i < 10; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /more lines/i }));
    }
    expect(screen.getByText("line-5001")).toBeTruthy();
    expect(screen.queryByText(/more lines not shown inline/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /more lines/i })).toBeNull();
  }, 30000);

  it("follows and updates the shared diff layout", async () => {
    useUi.setState({ reviewLayout: "split" });
    const diff = makeDiff(2);
    diff.data!.hunks[0]!.lines[0]!.kind = "context";
    diff.data!.hunks[0]!.lines[0]!.oldLine = 1;
    renderWithClient(<ReadOnlyDiff diff={diff} />);
    expect(screen.getAllByText("line-1")).toHaveLength(2);
    expect(screen.getByRole("radio", { name: "Split" }).getAttribute("aria-checked")).toBe("true");

    await userEvent.click(screen.getByRole("radio", { name: "Unified" }));
    expect(useUi.getState().reviewLayout).toBe("unified");
    expect(screen.getAllByText("line-1")).toHaveLength(1);
  });
});
