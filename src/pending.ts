/**
 * In-session queue for writes held by a `confirm` policy. A pending write
 * carries the exact operation closure, so confirming it in `/dual-mem pending`
 * applies the same validation, capacity check and change logging as an immediate write.
 * Curation candidates reuse the same queue and add a source and the triggering
 * evidence sentence.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { MemoryScope } from "./memory.js";
import type { ProvisionalCandidate } from "./provisional-store.js";
import type { RejectionInput, ReviewStore } from "./review-store.js";

export type PendingSource = "heuristic" | "model" | "dream";
/** Origin category: shared candidates come from the project provisional pool; local items belong to this session. */
export type PendingOrigin = "shared" | "local";
export type PendingProvenance = "capture" | "model";

export interface PendingToolResult {
  readonly content: Array<{ type: "text"; text: string }>;
  readonly details: unknown;
  readonly isError?: boolean;
}

export class PendingWriteStaleError extends Error {
  constructor(id: string) {
    super(`Pending write ${id} is stale: it was already confirmed or rejected.`);
    this.name = "PendingWriteStaleError";
  }
}

export interface PendingWrite {
  readonly id: string;
  readonly scope: MemoryScope;
  readonly operation: "upsert" | "delete" | "move";
  readonly description: string;
  readonly createdAt: string;
  /** Where a curation candidate came from; absent on confirm-policy tool writes. */
  readonly source?: PendingSource;
  /** Explicit origin category; shared items are reconciled from the project pool. */
  readonly origin: PendingOrigin;
  /** The user's sentence that triggered a curation candidate. */
  readonly evidence?: string;
  /** Candidate trust level shown while the proposal is still pending. */
  readonly provenance?: PendingProvenance;
  /** True for curation candidates, which are never saved until confirmed. */
  readonly proposalOnly?: boolean;
  readonly execute: () => Promise<PendingToolResult>;
  /** Optional async reject hook (e.g. record a rejected decision for a dream candidate). */
  readonly onReject?: (rejection?: RejectionInput) => Promise<void> | void;
}

export class PendingWrites {
  private sequence = 0;
  private readonly pending = new Map<string, PendingWrite>();

  add(
    input: Omit<PendingWrite, "id" | "createdAt"> & {
      readonly id?: string;
      readonly createdAt?: string;
    },
  ): PendingWrite {
    if (input.id !== undefined) {
      const existing = this.pending.get(input.id);
      if (existing !== undefined) return existing;
    }
    let sequence = this.sequence;
    if (input.id === undefined) {
      this.sequence += 1;
      sequence = this.sequence;
    }
    const pending: PendingWrite = {
      id: input.id ?? `pending-${sequence}`,
      createdAt: input.createdAt ?? new Date().toISOString(),
      ...input,
    };
    this.pending.set(pending.id, pending);
    return pending;
  }

  /** Overwrite one queued write in place so a refreshed candidate keeps its id and metadata. */
  replace(pending: PendingWrite): void {
    this.pending.set(pending.id, pending);
  }

  has(id: string): boolean {
    return this.pending.has(id);
  }

  take(id: string): PendingWrite | undefined {
    const pending = this.pending.get(id);
    if (pending !== undefined) this.pending.delete(id);
    return pending;
  }

  reject(id: string): PendingWrite | undefined {
    const pending = this.pending.get(id);
    if (pending !== undefined) this.pending.delete(id);
    return pending;
  }

  list(): PendingWrite[] {
    return [...this.pending.values()];
  }

  clear(): void {
    this.pending.clear();
  }

  /**
   * Replace the shared slice of the view with the authoritative pending set.
   * Session-local items stay untouched and ids already present are not duplicated.
   */
  reconcileShared(shared: readonly PendingWrite[]): void {
    const incoming = new Map<string, PendingWrite>();
    for (const item of shared) {
      if (item.origin === "shared") incoming.set(item.id, item);
    }
    for (const [id, item] of [...this.pending]) {
      if (item.origin === "shared" && !incoming.has(id)) this.pending.delete(id);
    }
    for (const [id, item] of incoming) {
      const existing = this.pending.get(id);
      if (existing !== undefined && existing.origin !== "shared") continue;
      this.pending.set(id, item);
    }
  }
}

/** One status line: total pending count and its shared/local split. */
export function formatPendingSummary(summary: PendingSummary): string {
  if (summary.total === 0) return "pending: 0";
  const base = `pending: ${summary.total} (shared ${summary.shared} · local ${summary.local})`;
  return summary.oldestDays === undefined ? base : `${base} · oldest ${summary.oldestDays}d`;
}

export interface PendingSummary {
  readonly total: number;
  readonly shared: number;
  readonly local: number;
  /** Whole days since the oldest pending item was created, when any exists. */
  readonly oldestDays?: number;
}

/** Dedupe by id and split the merged pending view by origin category. */
export function pendingCounts(pending: readonly PendingWrite[]): PendingSummary {
  let shared = 0;
  let local = 0;
  const seen = new Set<string>();
  for (const item of pending) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.origin === "shared") shared += 1;
    else local += 1;
  }
  return { total: shared + local, shared, local };
}

/** Backlog warning from a reconciled pending count. `curate.maxPending` is advisory: dream runs keep calling the model and queueing new proposals above it. */
export function formatPendingBacklogWarningForCount(
  count: number,
  maxPending: number,
): string | undefined {
  if (maxPending < 1 || count < maxPending) return undefined;
  return `pending dream backlog: ${count} candidate${count === 1 ? "" : "s"} at or above curate.maxPending (${maxPending}); dream runs still queue new proposals`;
}

/** One line per pending item with id, provenance and proposal-only marker. */
export function formatPendingDetails(pending: readonly PendingWrite[]): string[] {
  return pending.map((item) => {
    const tags: string[] = [];
    if (item.provenance !== undefined) tags.push(item.provenance);
    if (item.proposalOnly === true) tags.push("proposal-only");
    const tag = tags.length === 0 ? "" : ` [${tags.join(", ")}]`;
    return `- ${item.id}${tag} · ${item.description}`;
  });
}

/**
 * Pull the authoritative pending pool and sync only the shared slice of the view.
 * A read failure leaves the current view untouched so the next refresh can retry.
 */
export async function reconcileSharedPending(
  reviewStore: ReviewStore,
  projectKey: string,
  pendingWrites: PendingWrites,
  build: (candidate: ProvisionalCandidate) => PendingWrite,
): Promise<boolean> {
  let candidates: ProvisionalCandidate[];
  try {
    candidates = await reviewStore.listCandidates(projectKey);
  } catch {
    return false;
  }
  const pending = candidates.filter((candidate) => candidate.status === "pending").map(build);
  pendingWrites.reconcileShared(pending);
  return true;
}
