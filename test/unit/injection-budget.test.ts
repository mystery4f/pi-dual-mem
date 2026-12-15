/**
 * Injection budget: shared-domain entries drop oldest-modified first once the
 * two sections pass the limit; global and self entries never drop.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { describe, expect, it } from "vitest";
import type { EntryRecord } from "../../src/entry-file.js";
import { applyInjectionBudget, type PendingSections } from "../../src/injection-budget.js";

function entry(
  name: string,
  modifiedAt: string,
  type: EntryRecord["type"] = "gotcha",
): EntryRecord {
  return {
    name,
    description: "a description long enough to matter",
    type,
    createdAt: modifiedAt,
    modifiedAt,
    body: "fact",
  };
}

function sections(overrides: Partial<PendingSections> = {}): PendingSections {
  return { project: "demo", readable: true, global: [], self: [], shared: [], ...overrides };
}

describe("applyInjectionBudget", () => {
  it("keeps everything when the sections fit", () => {
    const result = applyInjectionBudget(
      sections({ self: [entry("only", "2026-01-01T00:00:00.000Z")] }),
      10_000,
    );
    expect(result.domains).toContain("only");
    expect(result.domains).not.toContain("hidden");
  });

  it("omits the description separator for a shared domain without one", () => {
    const result = applyInjectionBudget(
      sections({
        shared: [
          {
            name: "git",
            entries: [entry("commit style", "2026-01-01T00:00:00.000Z")],
          },
        ],
      }),
      10_000,
    );
    expect(result.domains).toContain("\n- git\n");
    expect(result.domains).not.toContain("- git —");
    expect(result.domains).toContain("## domain git\n");
  });

  it("drops the oldest entry of the last shared domain and marks the block", () => {
    const state = sections({
      global: [entry("g", "2026-01-01T00:00:00.000Z")],
      self: [entry("s", "2026-01-01T00:00:00.000Z")],
      shared: [
        {
          name: "pi-plugin",
          description: "pi plugin work",
          entries: [
            entry("old", "2026-01-01T00:00:00.000Z"),
            entry("new", "2026-06-01T00:00:00.000Z"),
          ],
        },
      ],
    });
    const result = applyInjectionBudget(state, 200);
    expect(result.domains).not.toMatch(/^- old — /m);
    expect(result.domains).toMatch(/\(\d+ older entries hidden to fit the injection budget\)/);
    expect(result.global).toContain("g");
    expect(result.domains).toContain("s");
  });

  it("never drops global or self entries, even when they alone exceed the limit", () => {
    const state = sections({
      global: [entry("g", "2026-01-01T00:00:00.000Z")],
      self: [entry("s", "2026-01-01T00:00:00.000Z")],
    });
    const result = applyInjectionBudget(state, 1);
    expect(result.global).toContain("g");
    expect(result.domains).toContain("s");
  });
});
