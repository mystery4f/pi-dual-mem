/**
 * Immutable view of the pending pool that `PendingReviewService` publishes for
 * its list, metadata and summary reads. Every transition returns a new value,
 * so a reader never sees a half-updated set of caches and the "which cache
 * wins" rules live in one pure place.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { PendingSummary } from "./pending.js";
import type { PendingMeta, PendingQueueItem, PendingQueueRead } from "./pending-queue.js";
import type { ReviewConflict, ReviewItem } from "./review-store.js";

/** One published view of the pending pool. */
export interface PendingSnapshot {
  /** Panel listing rows in canonical order. */
  readonly listingItems: readonly PendingQueueItem[];
  /** Review store items behind the listing; reused by the next pool read. */
  readonly reviewItems: readonly ReviewItem[];
  /** Unresolved sync conflicts reported with the listing. */
  readonly conflicts: readonly ReviewConflict[];
  /** True once one listing load completed for the current project. */
  readonly listingLoaded: boolean;
  /** Bundle metadata shown beside the listing. */
  readonly meta: PendingMeta | undefined;
  /** Live pending counts for status surfaces. */
  readonly summary: PendingSummary;
}

/** One completed listing load: rows, their review items, conflicts and metadata. */
export interface PendingListing {
  readonly items: readonly PendingQueueItem[];
  readonly reviewItems: readonly ReviewItem[];
  readonly conflicts: readonly ReviewConflict[];
  readonly meta: PendingMeta | undefined;
}

/** Fresh empty snapshot: every instance owns its own arrays and summary. */
export function emptyPendingSnapshot(): PendingSnapshot {
  return {
    listingItems: [],
    reviewItems: [],
    conflicts: [],
    listingLoaded: false,
    meta: undefined,
    summary: { total: 0, shared: 0, local: 0 },
  };
}

/** Summary projection of one queue read. */
export function pendingSummaryFromRead(read: PendingQueueRead): PendingSummary {
  return {
    total: read.summary.total,
    shared: read.summary.shared,
    local: read.summary.local,
    ...(read.summary.oldestPendingDays === undefined
      ? {}
      : { oldestDays: read.summary.oldestPendingDays }),
  };
}

/** No project selected while loading the listing: rows and metadata are dropped, the summary stays. */
export function snapshotWithClearedListing(snapshot: PendingSnapshot): PendingSnapshot {
  return {
    ...snapshot,
    listingItems: [],
    reviewItems: [],
    conflicts: [],
    listingLoaded: false,
    meta: undefined,
  };
}

/** Listing load failed: rows are cleared and the error shows in metadata, conflicts stay. */
export function snapshotWithListingError(
  snapshot: PendingSnapshot,
  message: string,
): PendingSnapshot {
  return {
    ...snapshot,
    listingItems: [],
    reviewItems: [],
    listingLoaded: true,
    meta: { loadError: message },
  };
}

/** Listing load succeeded: rows, review items, conflicts and metadata publish together. */
export function snapshotWithListing(
  snapshot: PendingSnapshot,
  listing: PendingListing,
): PendingSnapshot {
  return {
    ...snapshot,
    listingItems: listing.items,
    reviewItems: listing.reviewItems,
    conflicts: listing.conflicts,
    listingLoaded: true,
    meta: listing.meta,
  };
}

/** No project selected while reconciling: counts come from local writes, an unloaded listing follows. */
export function snapshotWithoutProject(
  snapshot: PendingSnapshot,
  local: PendingQueueRead,
): PendingSnapshot {
  return {
    ...snapshot,
    summary: pendingSummaryFromRead(local),
    ...(snapshot.listingLoaded ? {} : { listingItems: local.items }),
  };
}

/**
 * Pool read succeeded: the summary follows the read and a loaded listing
 * follows its new rows; local items are only read when the listing is unloaded.
 */
export function snapshotWithPoolRead(
  snapshot: PendingSnapshot,
  read: PendingQueueRead,
  localItems: () => readonly PendingQueueItem[],
): PendingSnapshot {
  return {
    ...snapshot,
    summary: pendingSummaryFromRead(read),
    listingItems: snapshot.listingLoaded ? read.items : localItems(),
  };
}

/** Pool read failed: counts fall back to local writes, and an empty listing refills from them. */
export function snapshotWithPoolFallback(
  snapshot: PendingSnapshot,
  local: PendingQueueRead,
): PendingSnapshot {
  return {
    ...snapshot,
    summary: pendingSummaryFromRead(local),
    ...(snapshot.listingLoaded && snapshot.listingItems.length > 0
      ? {}
      : { listingItems: local.items }),
  };
}
