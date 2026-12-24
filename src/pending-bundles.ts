/**
 * Read-only view model for pending review bundles: proposeBundle entries plus
 * capture provisional and quarantine counters, with local state labels for
 * blocked entries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ProposalBundle } from "./bundle-store.js";
import {
  type PendingBundleState,
  type PendingMeta,
  PendingQueue,
  type PendingQueueItem,
  pendingBundleQueueItems,
  pendingQueueMeta,
} from "./pending-queue.js";
import type { QuarantineStore } from "./quarantine.js";
import { ReviewStore } from "./review-store.js";
import type { MemoryFailure } from "./store.js";

export type { PendingBundleState, PendingMeta } from "./pending-queue.js";
export {
  bundleScanText,
  pendingBundleQueueItems,
  pendingQueueMeta,
  quarantineFindingForBundle,
} from "./pending-queue.js";

export interface PendingBundleEntry {
  readonly id: string;
  readonly bundle?: ProposalBundle;
  readonly state: PendingBundleState;
  readonly detail?: string;
  /** Revision token used to keep or drop local action-failure labels across refreshes. */
  readonly revision?: string;
  /** Whether the entry came from an unreadable active file rather than a parsed bundle. */
  readonly unreadable?: boolean;
}

export interface PendingBundleListing {
  readonly entries: readonly PendingBundleEntry[];
  readonly meta: PendingMeta;
}

export interface PendingBundleReviewInput {
  readonly projectKey: string;
  readonly dataDir?: string;
  readonly reviewStore?: ReviewStore;
  readonly quarantine?: QuarantineStore;
}

/** Map a bundle transaction failure onto the panel's visible state label. */
export function bundleFailureState(failure: MemoryFailure): PendingBundleState {
  if (failure.message.includes("was rolled back")) return "rolled-back";
  switch (failure.code) {
    case "E_STALE":
    case "E_NO_BUNDLE":
      return "stale";
    case "E_INVALID":
      return "invalid";
    case "E_CONFLICT":
    case "E_CAPACITY":
      return "conflict";
    case "E_LOCK_TIMEOUT":
      return "busy";
    default:
      return "error";
  }
}

function dataDirFor(input: PendingBundleReviewInput): string | undefined {
  if (input.dataDir !== undefined) return input.dataDir;
  const store = input.reviewStore as { dataRoot?: () => string } | undefined;
  return typeof store?.dataRoot === "function" ? store.dataRoot() : undefined;
}

export function pendingBundleEntryFromQueue(item: PendingQueueItem): PendingBundleEntry {
  return {
    id: item.id,
    ...(item.bundle === undefined ? {} : { bundle: item.bundle }),
    state: item.state,
    ...(item.detail === undefined ? {} : { detail: item.detail }),
    ...(item.revision === undefined ? {} : { revision: item.revision }),
    ...(item.unreadable === true ? { unreadable: true } : {}),
  };
}

/** Adapt pending queue items into the panel's pending bundle entries. */
export function pendingBundleEntriesFromQueue(
  items: readonly PendingQueueItem[],
): PendingBundleEntry[] {
  return pendingBundleQueueItems(items).map(pendingBundleEntryFromQueue);
}

export async function loadPendingBundleReview(
  input: PendingBundleReviewInput,
): Promise<PendingBundleListing> {
  const dataDir = dataDirFor(input);
  const reviewStore =
    input.reviewStore ?? (dataDir === undefined ? undefined : new ReviewStore(dataDir));
  let reviewItems: readonly import("./review-store.js").ReviewItem[] | undefined;
  if (reviewStore !== undefined) {
    const listing = await reviewStore.listDetailed(input.projectKey, { readOnly: true });
    reviewItems = [...listing.pending, ...listing.history];
  }
  const queue = new PendingQueue({
    ...(dataDir === undefined ? {} : { dataDir }),
    ...(input.quarantine === undefined ? {} : { quarantine: input.quarantine }),
  });
  const read = await queue.read(input.projectKey, {
    ...(reviewItems === undefined ? {} : { reviewItems }),
  });
  return {
    entries: pendingBundleEntriesFromQueue(read.items),
    meta: pendingQueueMeta(read.summary),
  };
}
