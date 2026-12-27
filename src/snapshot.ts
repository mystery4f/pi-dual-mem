/**
 * Per-session frozen memory snapshot. The first turn of a session captures both
 * stores and persists the result as a custom session entry; every later turn on
 * the same branch reuses that entry. A session replacement resets the cache.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import type { InjectionReport } from "./injection.js";
import type { UsageEntryTarget } from "./usage.js";

export const SNAPSHOT_CUSTOM_TYPE = "pi-dual-mem:snapshot";

export interface InjectionBudgetState {
  readonly limit: number;
  readonly used: number;
  readonly hidden: number;
  readonly overLimitBy: number;
  readonly unreadable: readonly string[];
  /** Per-section injection accounting (ADR-0108); absent on legacy snapshots. */
  readonly report?: InjectionReport;
}

export interface SnapshotContent {
  /** The rendered `dual-mem-profile` text; absent in legacy snapshots. */
  readonly profile?: string;
  readonly global: string;
  /** The rendered `dual-mem-domains` text (shared domains first, then self). */
  readonly domains: string;
  readonly budget?: InjectionBudgetState;
}

export interface SnapshotCaptureResult {
  readonly content: SnapshotContent;
  readonly injected?: readonly UsageEntryTarget[];
}

export interface MemorySnapshot extends SnapshotContent {
  readonly sessionId: string;
  readonly createdAt: string;
  /** Legacy snapshots only; a resumed old session reads this as self-domain text. */
  readonly project?: string;
}

export interface SnapshotCaptureOptions {
  /** Set false for a human-facing status peek that must not alter usage counters. */
  readonly recordUsage?: boolean;
}
export class SnapshotService {
  private current: MemorySnapshot | undefined;
  private activeSessionId: string | undefined;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly capture: (
      ctx: ExtensionContext,
    ) => Promise<SnapshotContent | SnapshotCaptureResult>,
    private readonly onSnapshotCreated?: (
      injected: readonly UsageEntryTarget[],
    ) => void | Promise<void>,
  ) {}

  reset(): void {
    this.current = undefined;
    this.activeSessionId = undefined;
  }

  getCurrent(): MemorySnapshot | undefined {
    return this.current;
  }

  async ensure(
    ctx: ExtensionContext,
    options: SnapshotCaptureOptions = {},
  ): Promise<MemorySnapshot> {
    const sessionId = ctx.sessionManager.getSessionId();
    if (this.current !== undefined && this.activeSessionId === sessionId) return this.current;
    const branch = ctx.sessionManager.getBranch();
    // A fork copies the parent branch into a new session file, so the latest
    // branch snapshot may belong to the parent session. Branch scope is the
    // validation: snapshots from unrelated sessions are never in this tree.
    const existing = findLatestSnapshot(branch, sessionId) ?? findLatestSnapshot(branch);
    if (existing !== undefined) {
      this.current = existing;
      this.activeSessionId = sessionId;
      return existing;
    }
    return this.refresh(ctx, options);
  }

  async refresh(
    ctx: ExtensionContext,
    options: SnapshotCaptureOptions = {},
  ): Promise<MemorySnapshot> {
    const captured = await this.capture(ctx);
    const content = "content" in captured ? captured.content : captured;
    const injected = "content" in captured ? captured.injected : undefined;
    const sessionId = ctx.sessionManager.getSessionId();
    const snapshot: MemorySnapshot = {
      sessionId,
      createdAt: new Date().toISOString(),
      ...content,
    };
    this.pi.appendEntry(SNAPSHOT_CUSTOM_TYPE, snapshot);
    if (options.recordUsage !== false && injected !== undefined && injected.length > 0) {
      try {
        await this.onSnapshotCreated?.(injected);
      } catch {
        // Usage counters are best-effort and must never break snapshot creation.
      }
    }
    this.current = snapshot;
    this.activeSessionId = sessionId;
    return snapshot;
  }
}

export function findLatestSnapshot(
  entries: readonly SessionEntry[],
  sessionId?: string,
): MemorySnapshot | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type !== "custom" || entry.customType !== SNAPSHOT_CUSTOM_TYPE) continue;
    const data = entry.data;
    if (!isSnapshot(data)) continue;
    if (sessionId !== undefined && data.sessionId !== sessionId) continue;
    return data;
  }
  return undefined;
}

function isSnapshot(value: unknown): value is MemorySnapshot {
  if (typeof value !== "object" || value === null) return false;
  const shape = value as {
    sessionId?: unknown;
    global?: unknown;
    domains?: unknown;
    project?: unknown;
  };
  if (typeof shape.sessionId !== "string" || typeof shape.global !== "string") return false;
  // New snapshots carry `domains`; legacy ones carry `project` and are read
  // as self-domain text by memorySections.
  return typeof shape.domains === "string" || typeof shape.project === "string";
}
