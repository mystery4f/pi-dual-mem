/**
 * Pending write queue: reject discards a record without executing it, and
 * curation metadata (source and evidence) is retained on the record.
 */
import { describe, expect, it } from "vitest";
import { formatPendingSummary, PendingWrites } from "../../src/pending.js";

function pendingInput(overrides: Partial<Parameters<PendingWrites["add"]>[0]> = {}) {
  return {
    scope: "domain" as const,
    operation: "upsert" as const,
    description: "candidate",
    execute: async () => ({ content: [], details: undefined }),
    ...overrides,
  };
}

describe("PendingWrites", () => {
  it("keeps curation source and evidence and rejects without executing", async () => {
    const queue = new PendingWrites();
    let executed = false;
    const pending = queue.add(
      pendingInput({
        source: "heuristic",
        evidence: "以后都别用 pnpm",
        execute: async () => {
          executed = true;
          return { content: [], details: undefined };
        },
      }),
    );

    expect(pending.source).toBe("heuristic");
    expect(pending.evidence).toBe("以后都别用 pnpm");
    expect(queue.list()).toEqual([pending]);
    expect(queue.reject(pending.id)).toEqual(pending);
    expect(queue.list()).toEqual([]);
    expect(queue.reject(pending.id)).toBeUndefined();
    expect(executed).toBe(false);
  });

  it("reports the pending count with a per-source breakdown", () => {
    const queue = new PendingWrites();
    queue.add(pendingInput({ source: "heuristic", evidence: "remember this" }));
    queue.add(pendingInput({ source: "model", evidence: "summary candidate" }));
    queue.add(pendingInput({ description: "confirm-policy write" }));

    expect(formatPendingSummary([])).toBe("pending: 0");
    expect(formatPendingSummary(queue.list())).toBe(
      "pending: 3 (heuristic 1, model 1, unspecified 1)",
    );
  });
});
