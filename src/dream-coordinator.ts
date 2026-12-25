/**
 * Project-level dream coordinator lease: one live session per project owns the
 * schedulers and dream execution. The lease is created atomically, refreshed by
 * heartbeat, reclaimed after its TTL expires, and released by token check.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { hostname as osHostname } from "node:os";
import { dirname, join } from "node:path";
import { atomicWrite, renameWithRetry, withFileLock } from "./file-lock.js";
import { encodeProjectKey } from "./project-key.js";

export const DREAM_COORDINATOR_VERSION = 1 as const;
export const DREAM_COORDINATOR_TTL_MS = 60_000;
export const DREAM_COORDINATOR_HEARTBEAT_MS = 15_000;
export const DREAM_COORDINATOR_RETRY_MS = 5_000;
export const DREAM_LEASE_LOST_MESSAGE =
  "Dream coordinator lease was lost; another session owns this project.";

export interface DreamCoordinatorLease {
  readonly version: 1;
  readonly projectKey: string;
  readonly token: string;
  readonly sessionId: string;
  readonly pid: number;
  readonly hostname: string;
  readonly acquiredAt: string;
  readonly heartbeatAt: string;
}

export interface DreamCoordinatorAcquireOptions {
  readonly projectKey: string;
  readonly sessionId: string;
  readonly pid?: number;
  readonly hostname?: string;
  readonly now?: () => Date;
  readonly ttlMs?: number;
  readonly heartbeatMs?: number;
}

export interface DreamCoordinatorLeaseHandle {
  readonly lease: DreamCoordinatorLease;
  verify(): Promise<boolean>;
  heartbeat(): Promise<boolean>;
  release(): Promise<void>;
}

export type DreamCoordinatorAcquireResult =
  | { readonly ok: true; readonly handle: DreamCoordinatorLeaseHandle }
  | {
      readonly ok: false;
      readonly message: string;
      readonly holder?: DreamCoordinatorLease;
    };

export type DreamCoordinatorLeaseInspection =
  | { readonly status: "missing"; readonly path: string }
  | { readonly status: "unreadable"; readonly path: string; readonly error: string }
  | { readonly status: "damaged"; readonly path: string }
  | { readonly status: "ok"; readonly path: string; readonly lease: DreamCoordinatorLease };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseLease(raw: string): DreamCoordinatorLease | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  if (
    parsed.version !== DREAM_COORDINATOR_VERSION ||
    typeof parsed.projectKey !== "string" ||
    typeof parsed.token !== "string" ||
    typeof parsed.sessionId !== "string" ||
    typeof parsed.pid !== "number" ||
    typeof parsed.hostname !== "string" ||
    typeof parsed.acquiredAt !== "string" ||
    typeof parsed.heartbeatAt !== "string"
  ) {
    return undefined;
  }
  return parsed as unknown as DreamCoordinatorLease;
}

function isStaleLease(lease: DreamCoordinatorLease, now: Date, ttlMs: number): boolean {
  const heartbeat = Date.parse(lease.heartbeatAt);
  if (!Number.isFinite(heartbeat)) return true;
  return now.getTime() - heartbeat > ttlMs;
}

async function readLeaseFile(path: string): Promise<DreamCoordinatorLease | undefined> {
  try {
    return parseLease(await readFile(path, "utf8"));
  } catch {
    return undefined;
  }
}

const LEASE_OPERATION_LOCK_STALE_MS = 5_000;
const LEASE_OPERATION_LOCK_TIMEOUT_MS = 2_000;

function withLeaseOperationLock<T>(
  path: string,
  task: () => Promise<T>,
  lockMkdir?: (path: string) => Promise<unknown>,
): Promise<T> {
  return withFileLock(`${path}.ops`, task, {
    timeoutMs: LEASE_OPERATION_LOCK_TIMEOUT_MS,
    staleMs: LEASE_OPERATION_LOCK_STALE_MS,
    mkdir: lockMkdir,
  });
}

function serializeLease(lease: DreamCoordinatorLease): string {
  return `${JSON.stringify(lease, null, 2)}\n`;
}

export interface DreamCoordinatorStoreOptions {
  /** Test seam for transient mkdir failures on the lease operation lock. */
  readonly lockMkdir?: (path: string) => Promise<unknown>;
}

export class DreamCoordinatorStore {
  private dataDir: string;
  private readonly lockMkdir: ((path: string) => Promise<unknown>) | undefined;

  constructor(dataDir: string, options: DreamCoordinatorStoreOptions = {}) {
    this.dataDir = dataDir;
    this.lockMkdir = options.lockMkdir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  pathFor(projectKey: string): string {
    return join(this.dataDir, "dreams", "coordinator", `${encodeProjectKey(projectKey)}.json`);
  }

  async load(projectKey: string): Promise<DreamCoordinatorLease | undefined> {
    return readLeaseFile(this.pathFor(projectKey));
  }

  /**
   * Read-only lease inspection that keeps missing, unreadable, damaged and
   * valid files distinct for diagnostics without changing the lease.
   */
  async inspectLease(projectKey: string): Promise<DreamCoordinatorLeaseInspection> {
    const path = this.pathFor(projectKey);
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing", path };
      return {
        status: "unreadable",
        path,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const lease = parseLease(raw);
    if (lease === undefined) return { status: "damaged", path };
    return { status: "ok", path, lease };
  }

  async acquire(options: DreamCoordinatorAcquireOptions): Promise<DreamCoordinatorAcquireResult> {
    const path = this.pathFor(options.projectKey);
    await mkdir(dirname(path), { recursive: true });
    const now = options.now ?? (() => new Date());
    const ttlMs = options.ttlMs ?? DREAM_COORDINATOR_TTL_MS;
    const token = randomUUID();
    const timestamp = now().toISOString();
    const lease: DreamCoordinatorLease = {
      version: DREAM_COORDINATOR_VERSION,
      projectKey: options.projectKey,
      token,
      sessionId: options.sessionId,
      pid: options.pid ?? process.pid,
      hostname: options.hostname ?? osHostname(),
      acquiredAt: timestamp,
      heartbeatAt: timestamp,
    };
    const payload = serializeLease(lease);
    try {
      return await withLeaseOperationLock(
        path,
        async () => {
          for (let attempt = 0; attempt < 3; attempt += 1) {
            const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
            try {
              await writeFile(temp, payload, "utf8");
              await link(temp, path);
              await rm(temp, { force: true }).catch(() => undefined);
              return { ok: true, handle: this.createHandle(path, lease, now) };
            } catch (error) {
              await rm(temp, { force: true }).catch(() => undefined);
              if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
                return {
                  ok: false,
                  message: `Cannot acquire dream coordinator lease at ${path}: ${
                    error instanceof Error ? error.message : String(error)
                  }`,
                };
              }
            }
            const holder = await readLeaseFile(path);
            if (holder !== undefined && !isStaleLease(holder, now(), ttlMs)) {
              return {
                ok: false,
                holder,
                message: `Dream coordinator lease is held by session ${holder.sessionId} (pid ${holder.pid}).`,
              };
            }
            await this.reclaimStaleLease(path, ttlMs, now);
          }
          return {
            ok: false,
            message: `Cannot acquire dream coordinator lease at ${path}: lease is contended.`,
          };
        },
        this.lockMkdir,
      );
    } catch (error) {
      return {
        ok: false,
        message: `Cannot acquire dream coordinator lease at ${path}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
  }

  private async reclaimStaleLease(path: string, ttlMs: number, now: () => Date): Promise<boolean> {
    const quarantine = `${path}.stale-${process.pid}-${randomUUID()}`;
    try {
      await renameWithRetry(path, quarantine);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT";
    }
    let raw: string | undefined;
    try {
      raw = await readFile(quarantine, "utf8");
    } catch {
      raw = undefined;
    }
    const moved = raw === undefined ? undefined : parseLease(raw);
    if (moved !== undefined && !isStaleLease(moved, now(), ttlMs)) {
      if (raw !== undefined) await this.restoreLease(path, raw);
      await rm(quarantine, { force: true }).catch(() => undefined);
      return false;
    }
    await rm(quarantine, { force: true }).catch(() => undefined);
    return true;
  }

  private async restoreLease(path: string, raw: string): Promise<void> {
    const temp = `${path}.restore-${process.pid}-${randomUUID()}`;
    try {
      await writeFile(temp, raw, "utf8");
      await link(temp, path);
    } catch {
      // Another session already created a lease; keep that owner in place.
    } finally {
      await rm(temp, { force: true }).catch(() => undefined);
    }
  }

  private createHandle(
    path: string,
    lease: DreamCoordinatorLease,
    now: () => Date,
  ): DreamCoordinatorLeaseHandle {
    let released = false;
    let lost = false;
    let queue: Promise<void> = Promise.resolve();
    const exclusive = <T>(task: () => Promise<T>): Promise<T> => {
      const result = queue.then(task, task);
      queue = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    };
    const verify = (): Promise<boolean> =>
      exclusive(async () => {
        if (released || lost) return false;
        const current = await readLeaseFile(path);
        if (current?.token !== lease.token) {
          lost = true;
          return false;
        }
        return true;
      });
    const heartbeat = (): Promise<boolean> =>
      exclusive(async () => {
        if (released || lost) return false;
        try {
          return await withLeaseOperationLock(
            path,
            async () => {
              const current = await readLeaseFile(path);
              if (current?.token !== lease.token) {
                lost = true;
                return false;
              }
              const next: DreamCoordinatorLease = {
                ...current,
                heartbeatAt: now().toISOString(),
              };
              try {
                await atomicWrite(path, serializeLease(next));
                return true;
              } catch {
                lost = true;
                return false;
              }
            },
            this.lockMkdir,
          );
        } catch {
          lost = true;
          return false;
        }
      });
    const release = (): Promise<void> =>
      exclusive(async () => {
        if (released) return;
        released = true;
        try {
          await withLeaseOperationLock(
            path,
            async () => {
              const current = await readLeaseFile(path);
              if (current?.token !== lease.token) return;
              await rm(path, { force: true });
            },
            this.lockMkdir,
          );
        } catch {
          // Lease directory may already be gone; release is best effort.
        }
      });
    return { lease, verify, heartbeat, release };
  }
}

export interface DreamCoordinatorOptions {
  readonly store: DreamCoordinatorStore;
  readonly projectKey: string;
  readonly sessionId: string;
  readonly pid?: number;
  readonly hostname?: string;
  readonly now?: () => Date;
  readonly ttlMs?: number;
  readonly heartbeatMs?: number;
  readonly retryMs?: number;
  readonly onBecomeLeader?: () => Promise<void> | void;
  readonly onHeartbeat?: () => void;
  readonly onLeadershipEnded?: (reason: "stopped" | "lost") => void;
}

export class DreamCoordinator {
  private readonly options: DreamCoordinatorOptions;
  private handle: DreamCoordinatorLeaseHandle | undefined;
  private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
  private retryTimer: ReturnType<typeof setInterval> | undefined;
  private stopping = false;
  private acquiring: Promise<boolean> | undefined;

  constructor(options: DreamCoordinatorOptions) {
    this.options = options;
  }

  get projectKey(): string {
    return this.options.projectKey;
  }

  isLeader(): boolean {
    return this.handle !== undefined && !this.stopping;
  }

  async start(): Promise<boolean> {
    this.stopping = false;
    const acquired = await this.attemptTakeover();
    if (!acquired && !this.stopping) this.startRetryTimer();
    return acquired;
  }

  async attemptTakeover(): Promise<boolean> {
    if (this.stopping) return false;
    if (this.handle !== undefined) {
      const ok = await this.handle.verify();
      if (ok) return true;
      await this.handleLost();
    }
    if (this.acquiring !== undefined) return this.acquiring;
    const attempt = (async (): Promise<boolean> => {
      const result = await this.options.store.acquire({
        projectKey: this.options.projectKey,
        sessionId: this.options.sessionId,
        ...(this.options.pid === undefined ? {} : { pid: this.options.pid }),
        ...(this.options.hostname === undefined ? {} : { hostname: this.options.hostname }),
        ...(this.options.now === undefined ? {} : { now: this.options.now }),
        ...(this.options.ttlMs === undefined ? {} : { ttlMs: this.options.ttlMs }),
        ...(this.options.heartbeatMs === undefined
          ? {}
          : { heartbeatMs: this.options.heartbeatMs }),
      });
      if (!result.ok) return false;
      if (this.stopping || this.handle !== undefined) {
        await result.handle.release();
        return false;
      }
      this.handle = result.handle;
      this.stopRetryTimer();
      this.startHeartbeatTimer();
      await this.options.onBecomeLeader?.();
      return true;
    })();
    this.acquiring = attempt;
    try {
      return await attempt;
    } finally {
      this.acquiring = undefined;
    }
  }

  async verify(): Promise<boolean> {
    if (this.handle === undefined || this.stopping) return false;
    const ok = await this.handle.verify();
    if (!ok) await this.handleLost();
    return ok;
  }

  async assertLeadership(): Promise<void> {
    if (await this.verify()) return;
    throw new Error(DREAM_LEASE_LOST_MESSAGE);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.stopHeartbeatTimer();
    this.stopRetryTimer();
    if (this.acquiring !== undefined) await this.acquiring.catch(() => false);
    const handle = this.handle;
    this.handle = undefined;
    if (handle !== undefined) await handle.release();
    if (handle !== undefined) this.options.onLeadershipEnded?.("stopped");
  }

  private async handleLost(): Promise<void> {
    if (this.stopping || this.handle === undefined) return;
    this.handle = undefined;
    this.stopHeartbeatTimer();
    if (!this.stopping) this.startRetryTimer();
    this.options.onLeadershipEnded?.("lost");
  }

  private startHeartbeatTimer(): void {
    this.stopHeartbeatTimer();
    const heartbeatMs = Math.max(1, this.options.heartbeatMs ?? DREAM_COORDINATOR_HEARTBEAT_MS);
    this.heartbeatTimer = setInterval(() => {
      const handle = this.handle;
      if (handle === undefined) return;
      void handle
        .heartbeat()
        .then((ok) => {
          if (!ok) {
            void this.handleLost();
            return;
          }
          try {
            this.options.onHeartbeat?.();
          } catch {
            // Callback failures must not be mistaken for a lost lease.
          }
        })
        .catch(() => {
          void this.handleLost();
        });
    }, heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  private stopHeartbeatTimer(): void {
    if (this.heartbeatTimer !== undefined) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = undefined;
  }

  private startRetryTimer(): void {
    if (this.retryTimer !== undefined || this.stopping) return;
    const retryMs = Math.max(1, this.options.retryMs ?? DREAM_COORDINATOR_RETRY_MS);
    this.retryTimer = setInterval(() => {
      void this.attemptTakeover().catch(() => false);
    }, retryMs);
    this.retryTimer.unref?.();
  }

  private stopRetryTimer(): void {
    if (this.retryTimer !== undefined) clearInterval(this.retryTimer);
    this.retryTimer = undefined;
  }
}
