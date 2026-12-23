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

interface OwnerTokenLockOptions {
  readonly kind: "file" | "directory";
  readonly waitMs: number;
  readonly staleMs: number;
  readonly heartbeatMs?: number;
  readonly retryMs?: number;
  readonly mkdir?: (path: string) => Promise<unknown>;
  readonly onTimeout: (lockPath: string) => Error;
  readonly onAcquireError?: (error: unknown, lockPath: string) => Error;
}

const OWNER_FILE = "owner.json";

function ownerPayload(token: string): string {
  return `${JSON.stringify({ token, pid: process.pid, createdAt: new Date().toISOString() })}\n`;
}

async function readOwnerToken(
  lockPath: string,
  kind: "file" | "directory",
): Promise<string | undefined> {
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
  kind: "file" | "directory",
  token: string,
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
      await handle.writeFile(ownerPayload(token), "utf8");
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
    await writeFile(join(lockPath, OWNER_FILE), ownerPayload(token), "utf8");
  } catch (error) {
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return true;
}

/**
 * Move a lock out of the way before deleting it, so two waiters that both saw
 * one stale lock cannot delete each other's freshly created lock. A lock that
 * turns out to be fresh after the move is put back.
 */
export async function reclaimStaleLock(
  lockPath: string,
  kind: "file" | "directory",
  staleMs: number,
): Promise<boolean> {
  const quarantine = `${lockPath}.stale-${process.pid}-${randomUUID()}`;
  try {
    await rename(lockPath, quarantine);
  } catch {
    return false;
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
  kind: "file" | "directory",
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
 * Cross-process lock with an owner token. A waiter may only take over a lock
 * older than the stale window, the holder refreshes the mtime while it works,
 * and release deletes the lock only when the token still belongs to us.
 */
export async function withOwnerTokenLock<T>(
  lockPath: string,
  task: () => Promise<T>,
  options: OwnerTokenLockOptions,
): Promise<T> {
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  const heartbeatMs = options.heartbeatMs ?? Math.max(250, Math.floor(options.staleMs / 3));
  const runMkdir = options.mkdir ?? mkdir;
  const token = randomUUID();
  const deadline = Date.now() + options.waitMs;
  if (options.kind === "file") {
    try {
      await mkdirWithRetry(dirname(lockPath), async (path) => mkdir(path, { recursive: true }));
    } catch (error) {
      throw options.onAcquireError?.(error, lockPath) ?? error;
    }
  }
  for (;;) {
    let acquired: boolean;
    try {
      acquired = await tryCreateOwnerLock(lockPath, options.kind, token, runMkdir);
    } catch (error) {
      throw options.onAcquireError?.(error, lockPath) ?? error;
    }
    if (acquired) break;
    const info = await stat(lockPath).catch(() => undefined);
    if (info !== undefined && Date.now() - info.mtimeMs > options.staleMs) {
      await reclaimStaleLock(lockPath, options.kind, options.staleMs);
      continue;
    }
    if (Date.now() >= deadline) throw options.onTimeout(lockPath);
    await new Promise((resolve) => setTimeout(resolve, retryMs));
  }
  let lost = false;
  const heartbeat = setInterval(() => {
    void (async () => {
      if (lost) return;
      const current = await readOwnerToken(lockPath, options.kind);
      if (current !== token) {
        lost = true;
        clearInterval(heartbeat);
        return;
      }
      const now = new Date();
      await utimes(lockPath, now, now).catch(() => undefined);
    })();
  }, heartbeatMs);
  heartbeat.unref();
  try {
    return await task();
  } finally {
    clearInterval(heartbeat);
    const current = await readOwnerToken(lockPath, options.kind);
    if (current === token) {
      await rm(lockPath, { recursive: options.kind === "directory", force: true }).catch(
        () => undefined,
      );
    }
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
