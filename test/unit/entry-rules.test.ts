/**
 * Entry limit resolution.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_DESCRIPTION_LIMIT, DEFAULT_ENTRY_BODY_LIMIT } from "../../src/entry-file.js";
import { resolveEntryLimits } from "../../src/entry-rules.js";

describe("resolveEntryLimits", () => {
  it("clamps configured limits to the defaults", () => {
    expect(
      resolveEntryLimits({
        descriptionLimit: DEFAULT_DESCRIPTION_LIMIT + 50,
        bodyLimit: DEFAULT_ENTRY_BODY_LIMIT + 100,
      }),
    ).toEqual({
      descriptionLimit: DEFAULT_DESCRIPTION_LIMIT,
      bodyLimit: DEFAULT_ENTRY_BODY_LIMIT,
    });
  });

  it("keeps lower explicit limits", () => {
    expect(resolveEntryLimits({ descriptionLimit: 50, bodyLimit: 80 })).toEqual({
      descriptionLimit: 50,
      bodyLimit: 80,
    });
  });
});
