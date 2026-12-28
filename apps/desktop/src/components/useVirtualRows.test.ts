import { createElement, useMemo, useRef, type ReactElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { computeWindow, keepPlace, offsetsOf, rowAtOffset, useVirtualRows } from "./useVirtualRows";

/** Rows of one height. */
const rowsOf = (count: number, height: number): readonly number[] => offsetsOf(Array.from({ length: count }, () => height));
const keysOf = (count: number): { key: string }[] => Array.from({ length: count }, (_, index) => ({ key: String(index) }));

describe("computeWindow", () => {
  it("renders only the visible rows plus overscan", () => {
    // 10 000 rows of 24 px, scrolled to row 500, 480 px viewport.
    const { start, end } = computeWindow(rowsOf(10_000, 24), 500 * 24, 480, 8);
    expect(start).toBe(492);
    expect(end).toBe(500 + 21 + 8);
    expect(end - start).toBeLessThan(40);
  });

  it("clamps at the edges", () => {
    expect(computeWindow(rowsOf(5, 24), 0, 480, 8)).toEqual({ start: 0, end: 5 });
    expect(computeWindow(rowsOf(100, 24), 99_999, 480, 2)).toEqual({ start: 97, end: 100 });
    expect(computeWindow(rowsOf(0, 24), 0, 480, 8)).toEqual({ start: 0, end: 0 });
  });

  it("finds its rows when they have different heights", () => {
    const offsets = offsetsOf([32, 22, 22, 0, 32, 10]);
    expect(offsets).toEqual([0, 32, 54, 76, 76, 108, 118]);
    expect([0, 31, 32, 75, 76, 107, 108, 5_000].map((distance) => rowAtOffset(offsets, distance))).toEqual([0, 0, 1, 2, 4, 4, 5, 5]);
    expect(computeWindow(offsets, 32, 44, 0)).toEqual({ start: 1, end: 5 });
  });
});

/** A list with these rows; each is as high as the number says. */
const list = (rows: [key: string, height: number][]) => ({ rows: rows.map(([key]) => ({ key })), offsets: offsetsOf(rows.map(([, height]) => height)) });

describe("keepPlace", () => {
  const before = list([["now", 60], ["a", 36], ["b", 36], ["c", 36], ["d", 36]]);

  it("keeps the first row on screen where it is when something above it grows", () => {
    // Row b is at 96 and the list is scrolled 10 px into it.
    const after = list([["now", 60], ["a", 36], ["a-open", 300], ["b", 36], ["c", 36], ["d", 36]]);
    expect(keepPlace(before, after, 106, 80)).toBe(406);
    expect(keepPlace(after, before, 406, 80)).toBe(106);
  });

  it("goes by the next row that still exists, else by the nearest one above", () => {
    expect(keepPlace(before, list([["now", 60], ["new", 36], ["c", 36], ["d", 36]]), 106, 80)).toBe(70);
    expect(keepPlace(before, list([["now", 60], ["a", 36]]), 106, 80)).toBe(60);
    expect(keepPlace(before, list([["other", 36]]), 106, 80)).toBe(0);
  });

  it("stays at the top", () => {
    expect(keepPlace(before, list([["new", 36], ["now", 60]]), 0, 80)).toBe(0);
  });
});

function Harness({ mounted }: { mounted: boolean }): ReactElement {
  const container = useRef<HTMLDivElement>(null);
  const { start } = useVirtualRows(container, useMemo(() => keysOf(1_000), []), useMemo(() => rowsOf(1_000, 20), []), 0);
  return createElement(
    "div",
    null,
    createElement("output", { "data-testid": "start" }, String(start)),
    mounted ? createElement("div", { ref: container, "data-testid": "list" }) : null,
  );
}

describe("useVirtualRows", () => {
  it("follows the scroll container after it is unmounted and recreated", () => {
    const { rerender } = render(createElement(Harness, { mounted: true }));
    rerender(createElement(Harness, { mounted: false }));
    rerender(createElement(Harness, { mounted: true }));
    const list: HTMLElement = screen.getByTestId("list");
    act(() => {
      list.scrollTop = 2_000;
      fireEvent.scroll(list);
    });
    expect(screen.getByTestId("start").textContent).toBe("100");
  });

  it("skips re-rendering when sub-row scroll events keep the same row window", () => {
    let renders = 0;
    function Counter() {
      renders += 1;
      const container = useRef<HTMLDivElement>(null);
      const { start, end } = useVirtualRows(container, useMemo(() => keysOf(1_000), []), useMemo(() => rowsOf(1_000, 32), []), 8);
      return createElement(
        "div",
        { ref: container, "data-testid": "scroll-box" },
        `${start}-${end}`,
      );
    }
    render(createElement(Counter));
    const initialRenders = renders;
    const box = screen.getByTestId("scroll-box");
    act(() => {
      box.scrollTop = 8;
      fireEvent.scroll(box);
      box.scrollTop = 16;
      fireEvent.scroll(box);
      box.scrollTop = 24;
      fireEvent.scroll(box);
    });
    expect(renders).toBe(initialRenders);
  });
});
