/**
 * Pending write queue: reject discards a record without executing it, and
 * curation metadata (source and evidence) is retained on the record.
 */
import { describe, expect, it } from "vitest";
import {
  formatPendingBacklogWarningForCount,
  formatPendingSummary,
  PendingWrites,
  pendingCounts,
} from "../../src/pending.js";

function pendingInput(overrides: Partial<Parameters<PendingWrites["add"]>[0]> = {}) {
  return {
    scope: "domain" as const,
    origin: "local" as const,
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

  it("formats the unified pending summary", () => {
    expect(formatPendingSummary({ total: 0, shared: 0, local: 0 })).toBe("pending: 0");
    expect(formatPendingSummary({ total: 3, shared: 1, local: 2 })).toBe(
      "pending: 3 (shared 1 · local 2)",
    );
  });

  it("dedupes pending counts by id and splits shared and local origins", () => {
    const queue = new PendingWrites();
    const shared = queue.add(pendingInput({ id: "shared-1", origin: "shared" }));
    const local = queue.add(pendingInput({ id: "local-1", origin: "local" }));
    expect(pendingCounts([shared, shared, local])).toEqual({ total: 2, shared: 1, local: 1 });
  });

  it("warns at or above the backlog threshold", () => {
    expect(formatPendingBacklogWarningForCount(2, 3)).toBeUndefined();
    expect(formatPendingBacklogWarningForCount(2, 2)).toBe(
      "pending dream backlog: 2 candidates at or above curate.maxPending (2); dream runs still queue new proposals",
    );
    expect(formatPendingBacklogWarningForCount(1, 1)).toBe(
      "pending dream backlog: 1 candidate at or above curate.maxPending (1); dream runs still queue new proposals",
    );
  });
});
