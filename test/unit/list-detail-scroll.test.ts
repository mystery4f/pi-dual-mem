/**
 * Unit tests for the one list-detail scroll model shared by the memory and
 * pending review panels: fixed line-page windows, variable-height card flow,
 * focus policies, detail clamping, overflow markers and body assembly.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import {
  buildScrollBody,
  MAX_DETAIL_SCROLL_STEP,
  resolveDetailWindow,
  resolveListWindow,
  scrollDetailBy,
  scrollDetailTo,
  scrollMarkers,
} from "../../src/ui/list-detail-scroll.js";

function uniform(count: number) {
  return { count, heightOf: () => 1 };
}

function heights(values: readonly number[]) {
  return { count: values.length, heightOf: (index: number) => values[index] ?? 1 };
}

describe("resolveListWindow fixed line page", () => {
  it("returns the whole list when it fits the budget", () => {
    const window = resolveListWindow({ rows: uniform(5), budget: 10 });
    expect(window).toEqual({
      start: 0,
      end: 5,
      total: 5,
      windowed: false,
      overBudget: false,
    });
  });

  it("reserves two rows for markers and reports the omitted counts", () => {
    const window = resolveListWindow({
      rows: uniform(10),
      budget: 6,
      policy: "follow",
      markerRows: 2,
      fullLastPage: true,
    });
    expect(window).toMatchObject({ start: 0, end: 4, windowed: true, overBudget: true });
    expect(scrollMarkers(window, "list")).toEqual({
      below: "↓ 6 more below",
    });
  });

  it("bottom-aligns the focused line when it moves below the window", () => {
    const window = resolveListWindow({
      rows: uniform(10),
      budget: 6,
      focusIndex: 8,
      scrollStart: 0,
      policy: "follow",
      markerRows: 2,
      fullLastPage: true,
    });
    expect(window).toMatchObject({ start: 5, end: 9 });
  });

  it("top-aligns the focused line when it moves above the window", () => {
    const window = resolveListWindow({
      rows: uniform(10),
      budget: 6,
      focusIndex: 2,
      scrollStart: 5,
      policy: "follow",
      markerRows: 2,
      fullLastPage: true,
    });
    expect(window).toMatchObject({ start: 2, end: 6 });
  });

  it("clamps a stale scroll start to a full last page", () => {
    const window = resolveListWindow({
      rows: uniform(10),
      budget: 6,
      scrollStart: 99,
      policy: "follow",
      markerRows: 2,
      fullLastPage: true,
    });
    expect(window).toMatchObject({ start: 6, end: 10 });
  });

  it("keeps a legal scroll start when nothing is focused", () => {
    const window = resolveListWindow({
      rows: uniform(18),
      budget: 8,
      scrollStart: 8,
      policy: "follow",
      markerRows: 2,
      fullLastPage: true,
    });
    expect(window).toMatchObject({ start: 8, end: 14 });
  });
});

describe("resolveListWindow variable-height flow", () => {
  it("shows every card when the total height fits", () => {
    const window = resolveListWindow({ rows: heights([2, 3]), budget: 10 });
    expect(window).toMatchObject({ start: 0, end: 2, windowed: false });
  });

  it("never splits a card across the window edge", () => {
    const window = resolveListWindow({ rows: heights([4, 4, 4]), budget: 6, policy: "top" });
    expect(window).toMatchObject({ start: 0, end: 1, windowed: true });
  });

  it("centers the focused card when the centre policy is active", () => {
    const window = resolveListWindow({
      rows: heights([2, 2, 2, 2, 2, 2]),
      budget: 6,
      focusIndex: 4,
      policy: "center",
    });
    expect(window).toMatchObject({ start: 3, end: 6 });
  });

  it("puts the focused card at the top when it is outside the window", () => {
    const window = resolveListWindow({
      rows: heights([2, 2, 2, 2, 2, 2]),
      budget: 6,
      focusIndex: 4,
      scrollStart: 0,
      policy: "top",
    });
    expect(window).toMatchObject({ start: 4, end: 6 });
  });

  it("scrolls from the requested start in manual mode", () => {
    const window = resolveListWindow({
      rows: heights([2, 2, 2, 2, 2, 2]),
      budget: 6,
      focusIndex: 0,
      scrollStart: 2,
      policy: "manual",
    });
    expect(window).toMatchObject({ start: 2, end: 5 });
  });

  it("shows one row in manual mode even when that row exceeds the budget", () => {
    const window = resolveListWindow({
      rows: heights([10, 2, 2]),
      budget: 4,
      scrollStart: 0,
      policy: "manual",
    });
    expect(window).toMatchObject({ start: 0, end: 1, windowed: true });
  });

  it("keeps the legacy empty slice for focus-driven policies on an oversized first row", () => {
    const centered = resolveListWindow({
      rows: heights([10, 2, 2]),
      budget: 4,
      focusIndex: 0,
      policy: "center",
    });
    expect(centered).toMatchObject({ start: 0, end: 0, windowed: true });
    const top = resolveListWindow({
      rows: heights([10, 2, 2]),
      budget: 4,
      focusIndex: 0,
      policy: "top",
    });
    expect(top).toMatchObject({ start: 0, end: 0, windowed: true });
  });

  it("keeps the legacy empty slice for a single oversized card under focus policies", () => {
    const window = resolveListWindow({ rows: heights([10]), budget: 4 });
    expect(window).toMatchObject({ start: 0, end: 0, windowed: true, overBudget: true });
    const manual = resolveListWindow({ rows: heights([10]), budget: 4, policy: "manual" });
    expect(manual).toMatchObject({ start: 0, end: 1, windowed: false, overBudget: true });
  });

  it("handles an empty list", () => {
    expect(resolveListWindow({ rows: uniform(0), budget: 4 })).toEqual({
      start: 0,
      end: 0,
      total: 0,
      windowed: false,
      overBudget: false,
    });
  });

  it("treats non-finite metrics as an empty list with a one-row budget", () => {
    expect(
      resolveListWindow({
        rows: { count: Number.NaN, heightOf: () => 1 },
        budget: Number.NaN,
      }),
    ).toEqual({ start: 0, end: 0, total: 0, windowed: false, overBudget: false });
  });
});

describe("resolveDetailWindow", () => {
  it("returns the whole detail when it fits the budget", () => {
    expect(resolveDetailWindow({ total: 5, budget: 8, scroll: 0 })).toEqual({
      start: 0,
      end: 5,
      total: 5,
      windowed: false,
      visible: 5,
      maxScroll: 0,
      scroll: 0,
    });
  });

  it("derives the visible slice and clamps a scroll past the end", () => {
    const window = resolveDetailWindow({ total: 20, budget: 8, scroll: 999 });
    expect(window).toMatchObject({
      start: 12,
      end: 20,
      windowed: true,
      visible: 8,
      maxScroll: 12,
      scroll: 12,
    });
  });

  it("clamps a negative scroll to the start", () => {
    const window = resolveDetailWindow({ total: 20, budget: 8, scroll: -4 });
    expect(window).toMatchObject({ start: 0, end: 8, scroll: 0 });
  });
});

describe("detail scrolling", () => {
  it("caps a relative step at the maximum scroll step", () => {
    expect(scrollDetailBy(0, 1000, 10, 999)).toBe(MAX_DETAIL_SCROLL_STEP);
    expect(scrollDetailBy(500, 1000, 10, -999)).toBe(500 - MAX_DETAIL_SCROLL_STEP);
  });

  it("bounds relative scrolling to the page range", () => {
    expect(scrollDetailBy(0, 20, 8, -3)).toBe(0);
    expect(scrollDetailBy(0, 20, 8, 100)).toBe(12);
    expect(scrollDetailBy(100, 20, 8, 1)).toBe(12);
  });

  it("moves to the end and start for absolute requests", () => {
    expect(scrollDetailTo(20, 8, Number.POSITIVE_INFINITY)).toBe(12);
    expect(scrollDetailTo(20, 8, 0)).toBe(0);
    expect(scrollDetailTo(20, 8, 99)).toBe(12);
  });

  it("returns the same position for a zero or non-finite step", () => {
    expect(scrollDetailBy(4, 20, 8, 0)).toBe(4);
    expect(scrollDetailBy(4, 20, 8, Number.NaN)).toBe(4);
  });
});

describe("scrollMarkers", () => {
  const window = { start: 3, end: 8, total: 10, windowed: true };

  it("uses the memory list wording", () => {
    expect(scrollMarkers(window, "list")).toEqual({
      above: "↑ 3 more above",
      below: "↓ 2 more below",
    });
  });

  it("uses the compact pending list wording", () => {
    expect(scrollMarkers(window, "list-compact")).toEqual({
      above: "↑ 3 more",
      below: "↓ 2 more",
    });
  });

  it("uses the detail line wording", () => {
    expect(scrollMarkers(window, "detail")).toEqual({
      above: "↑ 3 lines above",
      below: "↓ 2 lines below",
    });
  });

  it("omits markers for an unwindowed slice and sides that do not overflow", () => {
    expect(scrollMarkers({ ...window, windowed: false }, "list")).toEqual({});
    expect(scrollMarkers({ ...window, start: 0 }, "list")).toEqual({
      below: "↓ 2 more below",
    });
    expect(scrollMarkers({ ...window, end: 10 }, "detail")).toEqual({
      above: "↑ 3 lines above",
    });
  });
});

describe("buildScrollBody", () => {
  const window = { start: 1, end: 3, total: 5, windowed: true };

  it("places markers, row lines, separators and absolute target lines", () => {
    const body = buildScrollBody({
      window,
      markerKind: "list-compact",
      lineOffset: 10,
      renderLine: (line) => `|${line}|`,
      renderMarker: (line) => `~${line}~`,
      renderSeparator: () => "---",
      renderRow: (index) =>
        index === 1
          ? { lines: ["first", "second"], targetKey: "card-1" }
          : { lines: ["third"], targetKey: "card-2" },
    });
    expect(body.lines).toEqual([
      "~↑ 1 more~",
      "|first|",
      "|second|",
      "---",
      "|third|",
      "~↓ 2 more~",
    ]);
    expect(body.targets).toEqual([
      { line: 11, key: "card-1" },
      { line: 12, key: "card-1" },
      { line: 14, key: "card-2" },
    ]);
  });

  it("renders plain marker lines with the content wrapper by default", () => {
    const body = buildScrollBody({
      window,
      markerKind: "detail",
      renderLine: (line) => `|${line}|`,
      renderRow: (index) => ({ lines: [`line-${String(index)}`] }),
    });
    expect(body.lines).toEqual(["|↑ 1 lines above|", "|line-1|", "|line-2|", "|↓ 2 lines below|"]);
    expect(body.targets).toEqual([]);
  });

  it("does not draw a trailing separator", () => {
    const body = buildScrollBody({
      window: { start: 0, end: 2, total: 2, windowed: false },
      markerKind: "list",
      renderLine: (line) => line,
      renderSeparator: () => "---",
      renderRow: (index) => ({ lines: [`row-${String(index)}`] }),
    });
    expect(body.lines).toEqual(["row-0", "---", "row-1"]);
  });
});
