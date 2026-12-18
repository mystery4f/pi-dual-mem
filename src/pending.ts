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

export type PendingSource = "heuristic" | "model" | "dream";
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
  /** The user's sentence that triggered a curation candidate. */
  readonly evidence?: string;
  /** Candidate trust level shown while the proposal is still pending. */
  readonly provenance?: PendingProvenance;
  /** True for curation candidates, which are never saved until confirmed. */
  readonly proposalOnly?: boolean;
  readonly execute: () => Promise<PendingToolResult>;
  /** Optional async reject hook (e.g. persist a refused verdict for a provisional candidate). */
  readonly onReject?: () => Promise<void> | void;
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
}

/** One status line: total pending count and a per-source breakdown. */
export function formatPendingSummary(pending: readonly PendingWrite[]): string {
  if (pending.length === 0) return "pending: 0";
  const counts = new Map<string, number>();
  for (const item of pending) {
    const key = item.source ?? "unspecified";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const parts: string[] = [];
  for (const key of ["heuristic", "model", "dream", "unspecified"]) {
    const count = counts.get(key);
    if (count !== undefined) parts.push(`${key} ${count}`);
  }
  return `pending: ${pending.length} (${parts.join(", ")})`;
}

/** Count pending dream candidates eligible for the backlog warning threshold. */
export function countDreamPending(pending: readonly PendingWrite[]): number {
  return pending.filter((item) => item.source === "dream").length;
}

/**
 * Backlog warning for dream candidates. `curate.maxPending` is advisory:
 * dream runs keep calling the model and queueing new proposals above it.
 */
export function formatPendingBacklogWarning(
  pending: readonly PendingWrite[],
  maxPending: number,
): string | undefined {
  const count = countDreamPending(pending);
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
