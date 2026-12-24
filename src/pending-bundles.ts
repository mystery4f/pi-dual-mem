/**
 * Read-only view model for pending review bundles: proposeBundle entries plus
 * capture provisional and quarantine counters, with local state labels for
 * blocked entries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { BundleStore, ProposalBundle } from "./bundle-store.js";
import { PendingQueue, type PendingQueueItem, type PendingQueueSummary } from "./pending-queue.js";
import type { ProvisionalStore } from "./provisional-store.js";
import type { QuarantineStore } from "./quarantine.js";
import type { MemoryFailure } from "./store.js";

export { bundleScanText, quarantineFindingForBundle } from "./pending-queue.js";

export type PendingBundleState =
  | "pending"
  | "applied"
  | "rejected"
  | "refused"
  | "withdrawn"
  | "stale"
  | "invalid"
  | "quarantine"
  | "conflict"
  | "busy"
  | "rolled-back"
  | "error";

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

export interface PendingMeta {
  readonly provisionalRefused?: number;
  readonly quarantine?: number;
  readonly loadError?: string;
}

export interface PendingBundleListing {
  readonly entries: readonly PendingBundleEntry[];
  readonly meta: PendingMeta;
}

export interface PendingBundleReviewInput {
  readonly projectKey: string;
  readonly dataDir?: string;
  readonly bundleStore?: BundleStore;
  readonly provisionalStore?: ProvisionalStore;
  readonly quarantine?: QuarantineStore;
}

const STATE_RANK: Record<PendingBundleState, number> = {
  pending: 0,
  quarantine: 1,
  rejected: 2,
  refused: 3,
  withdrawn: 4,
  applied: 4,
  stale: 5,
  invalid: 6,
  conflict: 7,
  busy: 8,
  "rolled-back": 9,
  error: 10,
};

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

function bundleState(item: PendingQueueItem): PendingBundleState {
  if (item.unreadable === true || item.status === "invalid") return "invalid";
  if (item.quarantine !== undefined && item.status === "pending") return "quarantine";
  return item.status;
}

function dataDirFor(input: PendingBundleReviewInput): string | undefined {
  if (input.dataDir !== undefined) return input.dataDir;
  const store = input.bundleStore as { dataRoot?: () => string } | undefined;
  return typeof store?.dataRoot === "function" ? store.dataRoot() : undefined;
}

/** Pending bundle queue items in the panel's historical state-first order. */
export function pendingBundleQueueItems(items: readonly PendingQueueItem[]): PendingQueueItem[] {
  return items
    .filter((item) => item.origin === "legacy-bundle")
    .sort((left, right) => {
      const rank = STATE_RANK[bundleState(left)] - STATE_RANK[bundleState(right)];
      if (rank !== 0) return rank;
      const leftCreated = left.bundle?.createdAt ?? "";
      const rightCreated = right.bundle?.createdAt ?? "";
      if (leftCreated !== rightCreated) return leftCreated.localeCompare(rightCreated);
      return left.id.localeCompare(right.id);
    });
}

export function pendingBundleEntryFromQueue(item: PendingQueueItem): PendingBundleEntry {
  return {
    id: item.id,
    ...(item.bundle === undefined ? {} : { bundle: item.bundle }),
    state: bundleState(item),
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

/** Adapt the queue's read accounting into the pending review metadata shape. */
export function pendingQueueMeta(summary: PendingQueueSummary): PendingMeta {
  return {
    ...(summary.provisionalRefused === undefined
      ? {}
      : { provisionalRefused: summary.provisionalRefused }),
    ...(summary.quarantine === undefined ? {} : { quarantine: summary.quarantine }),
    ...(summary.errors.length === 0 ? {} : { loadError: summary.errors.join(" ") }),
  };
}

export async function loadPendingBundleReview(
  input: PendingBundleReviewInput,
): Promise<PendingBundleListing> {
  const dataDir = dataDirFor(input);
  const queue = new PendingQueue({
    ...(dataDir === undefined ? {} : { dataDir }),
    ...(input.bundleStore === undefined ? {} : { bundleStore: input.bundleStore }),
    ...(input.provisionalStore === undefined ? {} : { provisionalStore: input.provisionalStore }),
    ...(input.quarantine === undefined ? {} : { quarantine: input.quarantine }),
    readLegacySources: false,
  });
  const read = await queue.read(input.projectKey);
  return {
    entries: pendingBundleEntriesFromQueue(read.items),
    meta: pendingQueueMeta(read.summary),
  };
}
