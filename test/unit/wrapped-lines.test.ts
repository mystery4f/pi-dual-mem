/**
 * Unit tests for the wrapped-line helper shared by scrollable detail views.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { wrapLine } from "../../src/ui/wrapped-lines.js";

describe("wrapped lines", () => {
  it("wraps a long line to the requested width", () => {
    const wrapped = wrapLine("a long line that wraps at a narrow width", 10);
    expect(wrapped.length).toBeGreaterThan(1);
  });

  it("keeps short lines, empty lines and zero width", () => {
    expect(wrapLine("short", 80)).toEqual(["short"]);
    expect(wrapLine("", 10)).toEqual([""]);
    expect(wrapLine("text", 0)).toEqual([]);
  });
});
