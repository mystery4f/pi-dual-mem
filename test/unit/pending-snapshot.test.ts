/**
 * Unit tests for the pending snapshot transitions: the pure "which cache wins"
 * rules the review service used to spread across its mutable fields.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { describe, expect, it } from "vitest";
import type { PendingQueueItem, PendingQueueRead } from "../../src/pending-queue.js";
import {
  emptyPendingSnapshot,
  type PendingSnapshot,
  pendingSummaryFromRead,
  snapshotWithClearedListing,
  snapshotWithListing,
  snapshotWithListingError,
  snapshotWithoutProject,
  snapshotWithPoolFallback,
  snapshotWithPoolRead,
} from "../../src/pending-snapshot.js";
import type { ReviewConflict, ReviewItem } from "../../src/review-store.js";

function queueItem(id: string): PendingQueueItem {
  return {
    id,
    signature: `sig-${id}`,
    kind: "single",
    origin: "canonical",
    sourceOrder: 0,
    title: `Title ${id}`,
    description: `Summary ${id}`,
    status: "pending",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    operations: [],
    source: { kind: "dream" },
    state: "pending",
    displayTitle: `Title ${id}`,
    displaySummary: `Summary ${id}`,
    domains: [],
    sourceLabel: "dream",
  };
}

function reviewItem(id: string): ReviewItem {
  return {
    schema: 2,
    id,
    projectKey: "project-a",
    kind: "single",
    revision: "r1",
    signature: `sig-${id}`,
    title: `Title ${id}`,
    summary: `Summary ${id}`,
    source: { kind: "dream" },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    operations: [],
    status: "pending",
  };
}

function conflict(id: string): ReviewConflict {
  return {
    id,
    directory: "pending",
    canonicalPath: `/tmp/${id}.json`,
    canonical: undefined,
    copies: [],
    reason: "copy diverges",
  };
}

function queueRead(
  ids: readonly string[],
  counts: { total: number; shared: number; local: number; oldestDays?: number },
): PendingQueueRead {
  return {
    items: ids.map(queueItem),
    summary: {
      total: counts.total,
      shared: counts.shared,
      local: counts.local,
      byOrigin: { canonical: counts.shared, "legacy-bundle": 0, "legacy-provisional": 0 },
      invalidFiles: 0,
      skippedFiles: 0,
      errors: [],
      ...(counts.oldestDays === undefined ? {} : { oldestPendingDays: counts.oldestDays }),
    },
  };
}

function loadedSnapshot(): PendingSnapshot {
  return snapshotWithListing(emptyPendingSnapshot(), {
    items: [queueItem("a")],
    reviewItems: [reviewItem("a")],
    conflicts: [conflict("c1")],
    meta: { quarantine: 1 },
  });
}

/** Runs one transition and proves the input snapshot was not touched. */
function transition(
  current: PendingSnapshot,
  next: (snapshot: PendingSnapshot) => PendingSnapshot,
): PendingSnapshot {
  const before = structuredClone(current);
  const result = next(current);
  expect(current).toEqual(before);
  expect(result).not.toBe(current);
  return result;
}

describe("pending snapshot transitions", () => {
  it("publishes a loaded listing with rows, review items, conflicts and metadata together", () => {
    const empty = emptyPendingSnapshot();
    const next = transition(empty, () =>
      snapshotWithListing(empty, {
        items: [queueItem("a")],
        reviewItems: [reviewItem("a")],
        conflicts: [conflict("c1")],
        meta: { quarantine: 1 },
      }),
    );
    expect(next.listingItems.map((entry) => entry.id)).toEqual(["a"]);
    expect(next.reviewItems.map((entry) => entry.id)).toEqual(["a"]);
    expect(next.conflicts.map((entry) => entry.id)).toEqual(["c1"]);
    expect(next.meta).toEqual({ quarantine: 1 });
    expect(next.listingLoaded).toBe(true);
    expect(empty.listingItems).toEqual([]);
    expect(empty.reviewItems).toEqual([]);
    expect(empty.conflicts).toEqual([]);
    expect(empty.meta).toBeUndefined();
    expect(empty.listingLoaded).toBe(false);
  });

  it("gives every service its own empty snapshot", () => {
    const first = emptyPendingSnapshot();
    const second = emptyPendingSnapshot();
    expect(first).not.toBe(second);
    expect(first.listingItems).not.toBe(second.listingItems);
    expect(first.summary).not.toBe(second.summary);
    expect(first.summary).toEqual({ total: 0, shared: 0, local: 0 });
  });

  it("clears rows and metadata but keeps conflicts and the summary when a listing load fails", () => {
    const current = snapshotWithPoolRead(
      loadedSnapshot(),
      queueRead([], { total: 2, shared: 1, local: 1 }),
      () => [],
    );
    const next = transition(current, (snapshot) =>
      snapshotWithListingError(snapshot, "disk unreadable"),
    );
    expect(next.listingItems).toEqual([]);
    expect(next.reviewItems).toEqual([]);
    expect(next.conflicts.map((entry) => entry.id)).toEqual(["c1"]);
    expect(next.listingLoaded).toBe(true);
    expect(next.meta).toEqual({ loadError: "disk unreadable" });
    expect(next.summary).toEqual({ total: 2, shared: 1, local: 1 });
  });

  it("drops rows, conflicts and metadata when no project is selected for the listing", () => {
    const current = snapshotWithPoolRead(
      loadedSnapshot(),
      queueRead(["a"], { total: 1, shared: 1, local: 0 }),
      () => [],
    );
    const next = transition(current, snapshotWithClearedListing);
    expect(next.listingItems).toEqual([]);
    expect(next.reviewItems).toEqual([]);
    expect(next.conflicts).toEqual([]);
    expect(next.listingLoaded).toBe(false);
    expect(next.meta).toBeUndefined();
    expect(next.summary).toEqual({ total: 1, shared: 1, local: 0 });
  });

  it("follows the pool read rows when the listing is loaded and projects the summary", () => {
    const current = loadedSnapshot();
    let localReads = 0;
    const next = transition(current, (snapshot) =>
      snapshotWithPoolRead(
        snapshot,
        queueRead(["a", "b"], { total: 2, shared: 1, local: 1, oldestDays: 3 }),
        () => {
          localReads += 1;
          return [queueItem("local-only")];
        },
      ),
    );
    expect(next.listingItems.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(next.summary).toEqual({ total: 2, shared: 1, local: 1, oldestDays: 3 });
    expect(next.reviewItems).toEqual(current.reviewItems);
    expect(next.conflicts).toEqual(current.conflicts);
    expect(next.meta).toEqual(current.meta);
    expect(localReads).toBe(0);
  });

  it("uses the local items when the listing was never loaded", () => {
    const current = emptyPendingSnapshot();
    const next = transition(current, (snapshot) =>
      snapshotWithPoolRead(snapshot, queueRead(["a"], { total: 1, shared: 1, local: 0 }), () => [
        queueItem("local-only"),
      ]),
    );
    expect(next.listingItems.map((entry) => entry.id)).toEqual(["local-only"]);
    expect(next.listingLoaded).toBe(false);
    expect(next.summary).toEqual({ total: 1, shared: 1, local: 0 });
  });

  it("keeps loaded rows on a failed pool read and refills only an empty listing", () => {
    const loaded = snapshotWithPoolRead(
      loadedSnapshot(),
      queueRead(["a"], { total: 1, shared: 1, local: 0 }),
      () => [],
    );
    const kept = transition(loaded, (snapshot) =>
      snapshotWithPoolFallback(
        snapshot,
        queueRead(["local-only"], { total: 1, shared: 0, local: 1 }),
      ),
    );
    expect(kept.listingItems.map((entry) => entry.id)).toEqual(["a"]);
    expect(kept.summary).toEqual({ total: 1, shared: 0, local: 1 });

    const empty = snapshotWithPoolRead(
      loadedSnapshot(),
      queueRead([], { total: 0, shared: 0, local: 0 }),
      () => [],
    );
    const refilled = transition(empty, (snapshot) =>
      snapshotWithPoolFallback(
        snapshot,
        queueRead(["local-only"], { total: 1, shared: 0, local: 1 }),
      ),
    );
    expect(refilled.listingItems.map((entry) => entry.id)).toEqual(["local-only"]);
  });

  it("takes the local summary without a project and fills rows only for an unloaded listing", () => {
    const loaded = snapshotWithPoolRead(
      loadedSnapshot(),
      queueRead(["a"], { total: 1, shared: 1, local: 0 }),
      () => [],
    );
    const kept = transition(loaded, (snapshot) =>
      snapshotWithoutProject(
        snapshot,
        queueRead(["local-only"], { total: 1, shared: 0, local: 1 }),
      ),
    );
    expect(kept.listingItems.map((entry) => entry.id)).toEqual(["a"]);
    expect(kept.summary).toEqual({ total: 1, shared: 0, local: 1 });

    const fresh = transition(emptyPendingSnapshot(), (snapshot) =>
      snapshotWithoutProject(
        snapshot,
        queueRead(["local-only"], { total: 1, shared: 0, local: 1 }),
      ),
    );
    expect(fresh.listingItems.map((entry) => entry.id)).toEqual(["local-only"]);
    expect(fresh.listingLoaded).toBe(false);
  });

  it("projects a queue read summary without keeping the read's oldest day when absent", () => {
    expect(pendingSummaryFromRead(queueRead([], { total: 0, shared: 0, local: 0 }))).toEqual({
      total: 0,
      shared: 0,
      local: 0,
    });
    expect(
      pendingSummaryFromRead(queueRead([], { total: 2, shared: 2, local: 0, oldestDays: 4 })),
    ).toEqual({ total: 2, shared: 2, local: 0, oldestDays: 4 });
  });
});
