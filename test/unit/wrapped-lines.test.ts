/**
 * Unit tests for the wrapped-line cache: wrapping once per (lines, width),
 * reusing the result while neither changes, and re-wrapping on a width or
 * content change.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { createWrappedLinesCache, wrapLine } from "../../src/ui/wrapped-lines.js";

describe("wrapped lines", () => {
  it("reuses the wrapped result for the same lines and width", () => {
    const cache = createWrappedLinesCache();
    const lines = ["a long line that wraps at a narrow width", "short"];
    const first = cache.get(lines, 10);
    const second = cache.get(lines, 10);
    expect(second).toBe(first);
  });

  it("re-wraps when the width changes", () => {
    const cache = createWrappedLinesCache();
    const lines = ["a long line that wraps at a narrow width"];
    const narrow = cache.get(lines, 10);
    const wide = cache.get(lines, 80);
    expect(wide).not.toBe(narrow);
    expect(wide).toHaveLength(1);
    expect(narrow.length).toBeGreaterThan(1);
  });

  it("re-wraps when the lines change", () => {
    const cache = createWrappedLinesCache();
    const first = cache.get(["one"], 80);
    const second = cache.get(["two"], 80);
    expect(second).not.toBe(first);
    expect(second).toEqual(["two"]);
  });

  it("keeps empty lines and drops nothing at width zero", () => {
    expect(wrapLine("", 10)).toEqual([""]);
    expect(wrapLine("text", 0)).toEqual([]);
  });
});
