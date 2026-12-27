/**
 * Cross-process locks and atomic file writes shared by the stores: file and
 * directory locks with an owner token, a heartbeat and stale-window takeover,
 * rename-with-retry for transient Windows sharing errors, and `atomicWrite`.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { link, mkdir, open, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

export interface FileLockOptions {
  readonly timeoutMs?: number;
  readonly staleMs?: number;
  readonly retryMs?: number;
  /** Test seam for heartbeat timing; defaults to one third of the stale window. */
  readonly heartbeatMs?: number;
  /** Test seam for transient mkdir failures. */
  readonly mkdir?: (path: string) => Promise<unknown>;
}

const DEFAULT_TIMEOUT_MS = 2_000;
const DEFAULT_STALE_MS = 5_000;
const DEFAULT_RETRY_MS = 2;
const TRANSIENT_FS_RETRY_CODES = new Set(["EPERM", "EACCES", "EBUSY"]);
const TRANSIENT_FS_MAX_ATTEMPTS = 10;
const TRANSIENT_FS_RETRY_MS = 25;

interface TransientRetryOptions {
  readonly delayMs?: number;
  readonly maxAttempts?: number;
}

async function retryTransientFs<T>(
  operation: () => Promise<T>,
  options: TransientRetryOptions = {},
): Promise<T> {
  const delayMs = options.delayMs ?? TRANSIENT_FS_RETRY_MS;
  const maxAttempts = options.maxAttempts ?? TRANSIENT_FS_MAX_ATTEMPTS;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (!TRANSIENT_FS_RETRY_CODES.has(code) || attempt >= maxAttempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

/**
 * Rename with retries for transient Windows sharing errors (antivirus or a
 * concurrent reader holding the destination open).
 */
export interface RenameWithRetryOptions {
  readonly rename?: (from: string, to: string) => Promise<void>;
  readonly delayMs?: number;
}

export async function renameWithRetry(
  from: string,
  to: string,
  options: RenameWithRetryOptions = {},
): Promise<void> {
  const runRename = options.rename ?? rename;
  const delayMs = options.delayMs ?? TRANSIENT_FS_RETRY_MS;
  await retryTransientFs(() => runRename(from, to), { delayMs });
}

/**
 * Write a file through a temporary file in the same directory and a
 * `renameWithRetry` onto the target, so a failed write leaves the previous
 * file complete.
 */
export interface AtomicWriteOptions {
  /** Test seam for a failing or observable rename. */
  readonly rename?: (from: string, to: string) => Promise<void>;
}

export async function atomicWrite(
  path: string,
  content: string,
  options: AtomicWriteOptions = {},
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temp, content, "utf8");
    await renameWithRetry(temp, path, { rename: options.rename });
  } finally {
    await rm(temp, { force: true }).catch(() => undefined);
  }
}

export type OwnerLockKind = "file" | "directory";

export interface OwnerLockHandle {
  /** True while this handle's token still owns the lock. */
  verify(): Promise<boolean>;
  /** Remove the lock only when this handle's token still owns it. */
  release(): Promise<void>;
}

export interface AcquireOwnerLockOptions {
  readonly kind?: OwnerLockKind;
  /** How long a waiter retries before giving up; defaults to 0 (one attempt). */
  readonly waitMs?: number;
  readonly staleMs: number;
  readonly retryMs?: number;
  /**
   * Heartbeat interval for long-lived leases; defaults to one third of the
   * stale window. Ignored when `longLived` is false.
   */
  readonly heartbeatMs?: number;
  /**
   * A long-lived lease keeps a token-checked heartbeat so a holder that works
   * longer than `staleMs` keeps the lock; a short-lived lease does not.
   * Defaults to true.
   */
  readonly longLived?: boolean;
  /**
   * Payload written for the owner token. The default is
   * `{ token, pid, createdAt }` followed by a newline; stores with a different
   * on-disk payload supply their own fields here.
   */
  readonly payload?: (token: string) => string;
  /**
   * Fixed attempt budget for callers that do not wait. When set, the wait
   * deadline is ignored and the lock fails after this many attempts.
   */
  readonly maxAttempts?: number;
  /** Test seam for transient mkdir failures on directory locks. */
  readonly mkdir?: (path: string) => Promise<unknown>;
  readonly onTimeout?: (lockPath: string) => Error;
  readonly onAcquireError?: (error: unknown, lockPath: string) => Error;
}

interface OwnerTokenLockOptions {
  readonly kind: OwnerLockKind;
  readonly waitMs: number;
  readonly staleMs: number;
  readonly heartbeatMs?: number;
  readonly retryMs?: number;
  readonly mkdir?: (path: string) => Promise<unknown>;
  readonly onTimeout: (lockPath: string) => Error;
  readonly onAcquireError?: (error: unknown, lockPath: string) => Error;
}

const OWNER_FILE = "owner.json";

function defaultOwnerPayload(token: string): string {
  return `${JSON.stringify({ token, pid: process.pid, createdAt: new Date().toISOString() })}\n`;
}

async function readOwnerToken(lockPath: string, kind: OwnerLockKind): Promise<string | undefined> {
  try {
    const raw = await readFile(kind === "file" ? lockPath : join(lockPath, OWNER_FILE), "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { token?: unknown }).token === "string"
    ) {
      return (parsed as { token: string }).token;
    }
  } catch {
    // A missing, legacy or unreadable lock body is treated as another owner's lock.
  }
  return undefined;
}

async function tryCreateOwnerLock(
  lockPath: string,
  kind: OwnerLockKind,
  payload: string,
  runMkdir: (path: string) => Promise<unknown>,
): Promise<boolean> {
  if (kind === "file") {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    try {
      await handle.writeFile(payload, "utf8");
    } catch (error) {
      await rm(lockPath, { force: true }).catch(() => undefined);
      throw error;
    } finally {
      await handle.close().catch(() => undefined);
    }
    return true;
  }
  try {
    await mkdirWithRetry(lockPath, runMkdir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
  try {
    await writeFile(join(lockPath, OWNER_FILE), payload, "utf8");
  } catch (error) {
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return true;
}

/**
 * Move a lock out of the way before deleting it, so two waiters that both saw
 * one stale lock cannot delete each other's freshly created lock. A lock that
 * turns out to be fresh after the move is put back without clobbering a lock
 * another waiter created meanwhile.
 *
 * Returns true when the lock was removed or had already vanished, false when a
 * fresh lock was put back or could not be moved.
 */
export async function reclaimStaleLock(
  lockPath: string,
  kind: OwnerLockKind,
  staleMs: number,
): Promise<boolean> {
  const quarantine = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
  try {
    await rename(lockPath, quarantine);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
  const moved = await stat(quarantine).catch(() => undefined);
  if (moved !== undefined && Date.now() - moved.mtimeMs <= staleMs) {
    await restoreQuarantinedLock(lockPath, quarantine, kind);
    return false;
  }
  await rm(quarantine, { recursive: kind === "directory", force: true }).catch(() => undefined);
  return true;
}

async function restoreQuarantinedLock(
  lockPath: string,
  quarantine: string,
  kind: OwnerLockKind,
): Promise<void> {
  if (kind === "file") {
    try {
      await link(quarantine, lockPath);
    } catch {
      // Another waiter already created a new lock; keep that owner in place.
    }
    await rm(quarantine, { force: true }).catch(() => undefined);
    return;
  }
  try {
    await rename(quarantine, lockPath);
  } catch {
    await rm(quarantine, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Cross-process lease with an owner token: a waiter may only take over a lock
 * older than the stale window, a long-lived holder refreshes the mtime through
 * a token-checked heartbeat, `verify()` reports whether the token still owns
 * the lock, and `release()` deletes the lock only when the token still belongs
 * to this handle.
 */
export async function acquireOwnerLock(
  lockPath: string,
  options: AcquireOwnerLockOptions,
): Promise<OwnerLockHandle> {
  const kind = options.kind ?? "file";
  const waitMs = options.waitMs ?? 0;
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  const longLived = options.longLived ?? true;
  const heartbeatMs = options.heartbeatMs ?? Math.max(250, Math.floor(options.staleMs / 3));
  const runMkdir = options.mkdir ?? mkdir;
  const timeoutError = () =>
    options.onTimeout?.(lockPath) ?? new Error(`Timed out waiting for lock ${lockPath}.`);
  const token = randomUUID();
  const payload = (options.payload ?? defaultOwnerPayload)(token);
  const deadline = Date.now() + waitMs;
  if (kind === "file") {
    try {
      await mkdirWithRetry(dirname(lockPath), async (path) => mkdir(path, { recursive: true }));
    } catch (error) {
      throw options.onAcquireError?.(error, lockPath) ?? error;
    }
  }
  let attempt = 0;
  for (;;) {
    attempt += 1;
    let acquired: boolean;
    try {
      acquired = await tryCreateOwnerLock(lockPath, kind, payload, runMkdir);
    } catch (error) {
      // On Windows an exclusive create can briefly fail with a sharing error
      // while the previous holder is deleting the lock file: treat it as a
      // lost race and retry within the wait budget instead of dropping the work.
      const code = (error as NodeJS.ErrnoException).code ?? "";
      if (kind !== "file" || !TRANSIENT_FS_RETRY_CODES.has(code)) {
        throw options.onAcquireError?.(error, lockPath) ?? error;
      }
      acquired = false;
    }
    if (acquired) break;
    if (options.maxAttempts !== undefined && attempt >= options.maxAttempts) throw timeoutError();
    const info = await stat(lockPath).catch(() => undefined);
    if (info === undefined) {
      if (options.maxAttempts !== undefined) continue;
      if (Date.now() >= deadline) throw timeoutError();
      continue;
    }
    if (Date.now() - info.mtimeMs > options.staleMs) {
      if (await reclaimStaleLock(lockPath, kind, options.staleMs)) continue;
    }
    if (options.maxAttempts !== undefined) throw timeoutError();
    if (Date.now() >= deadline) throw timeoutError();
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  let released = false;
  let lost = false;
  const ownsLock = async (): Promise<boolean> => (await readOwnerToken(lockPath, kind)) === token;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  if (longLived) {
    heartbeat = setInterval(
      () => {
        void (async () => {
          if (released || lost) return;
          if (!(await ownsLock())) {
            lost = true;
            if (heartbeat !== undefined) clearInterval(heartbeat);
            return;
          }
          const now = new Date();
          await utimes(lockPath, now, now).catch(() => {
            lost = true;
          });
        })();
      },
      Math.max(1, heartbeatMs),
    );
    heartbeat.unref();
  }
  const verify = async (): Promise<boolean> => {
    if (released || lost) return false;
    const owned = await ownsLock();
    if (!owned) lost = true;
    return owned;
  };
  const release = async (): Promise<void> => {
    if (released) return;
    released = true;
    if (heartbeat !== undefined) clearInterval(heartbeat);
    if (!(await ownsLock())) return;
    await rm(lockPath, { recursive: kind === "directory", force: true }).catch(() => undefined);
  };
  return { verify, release };
}

/**
 * Callback wrapper over `acquireOwnerLock`: the lock is held for the duration
 * of `task` and released with the same token check in `finally`.
 */
export async function withOwnerTokenLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: OwnerTokenLockOptions,
): Promise<T> {
  const handle = await acquireOwnerLock(lockPath, {
    kind: options.kind,
    waitMs: options.waitMs,
    staleMs: options.staleMs,
    heartbeatMs: options.heartbeatMs,
    retryMs: options.retryMs,
    longLived: true,
    mkdir: options.mkdir,
    onTimeout: options.onTimeout,
    onAcquireError: options.onAcquireError,
  });
  try {
    return await task();
  } finally {
    await handle.release();
  }
}

async function mkdirWithRetry(
  path: string,
  runMkdir: (path: string) => Promise<unknown>,
): Promise<void> {
  await retryTransientFs(async () => {
    await runMkdir(path);
  });
}

export async function withFileLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: FileLockOptions = {},
): Promise<T> {
  return withOwnerTokenLock(lockPath, task, {
    kind: "directory",
    waitMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    staleMs: options.staleMs ?? DEFAULT_STALE_MS,
    heartbeatMs: options.heartbeatMs,
    retryMs: options.retryMs ?? DEFAULT_RETRY_MS,
    mkdir: options.mkdir,
    onTimeout: (path) => new Error(`Timed out waiting for file lock ${path}.`),
  });
}
