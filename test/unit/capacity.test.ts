/**
 * Index-usage thresholds and model-facing capacity text.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { formatIndexCapacity, indexCapacity, NEAR_FULL_PERCENT } from "../../src/capacity.js";

describe("indexCapacity", () => {
  it("keeps 48 and 75 percent in the ok band", () => {
    expect(indexCapacity(4_800, 10_000)).toMatchObject({ percent: 48, level: "ok" });
    expect(indexCapacity(7_500, 10_000)).toMatchObject({ percent: 75, level: "ok" });
  });

  it("marks the near-full band from 90 percent", () => {
    expect(NEAR_FULL_PERCENT).toBe(90);
    expect(indexCapacity(9_000, 10_000)).toMatchObject({ percent: 90, level: "near" });
  });

  it("marks a full index at 100 percent and clamps usage above the limit", () => {
    expect(indexCapacity(10_000, 10_000)).toMatchObject({ percent: 100, level: "full" });
    expect(indexCapacity(12_000, 10_000)).toMatchObject({ percent: 100, level: "full" });
  });

  it("treats a missing limit as zero percent without a warning", () => {
    expect(indexCapacity(42, 0)).toEqual({ usage: 42, limit: 0, percent: 0, level: "ok" });
  });
});

describe("formatIndexCapacity", () => {
  it("prints usage, limit and percent on one line", () => {
    expect(formatIndexCapacity(4_800, 10_000)).toBe("4,800 / 10,000 characters (48%)");
  });

  it("adds the near-full and full hints", () => {
    expect(formatIndexCapacity(9_000, 10_000)).toBe(
      "9,000 / 10,000 characters (90%, near full; /dual-mem audit lists candidates)",
    );
    expect(formatIndexCapacity(10_000, 10_000)).toBe(
      "10,000 / 10,000 characters (100%, full; merge or delete entries first; /dual-mem audit lists candidates)",
    );
  });
});
