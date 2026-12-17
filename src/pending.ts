/**
 * In-session queue for writes held by a `confirm` policy. A pending write
 * carries the exact operation closure, so `/dual-mem confirm <id>` applies the
 * same validation, capacity check and change logging as an immediate write.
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
}

export class PendingWrites {
  private sequence = 0;
  private readonly pending = new Map<string, PendingWrite>();

  add(input: Omit<PendingWrite, "id" | "createdAt">): PendingWrite {
    this.sequence += 1;
    const pending: PendingWrite = {
      id: `pending-${this.sequence}`,
      createdAt: new Date().toISOString(),
      ...input,
    };
    this.pending.set(pending.id, pending);
    return pending;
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
