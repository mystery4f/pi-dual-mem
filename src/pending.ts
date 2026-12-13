/**
 * In-session queue for writes held by a `confirm` policy. A pending write
 * carries the exact operation closure, so `/dual-mem confirm <id>` applies the
 * same validation, capacity check and change logging as an immediate write.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { MemoryScope } from "./memory.js";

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

  list(): PendingWrite[] {
    return [...this.pending.values()];
  }

  clear(): void {
    this.pending.clear();
  }
}
