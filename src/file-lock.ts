/**
 * Cross-process file lock based on exclusive directory creation. Used for
 * small project-level dream state files that must never be read-modify-written
 * by two sessions at once.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface FileLockOptions {
  readonly timeoutMs?: number;
  readonly staleMs?: number;
  readonly retryMs?: number;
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
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
  const retryMs = options.retryMs ?? DEFAULT_RETRY_MS;
  const runMkdir = options.mkdir ?? mkdir;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await mkdirWithRetry(lockPath, runMkdir);
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw error;
      const info = await stat(lockPath).catch(() => undefined);
      if (info !== undefined && Date.now() - info.mtimeMs > staleMs) {
        await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
        continue;
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for file lock ${lockPath}.`);
      }
      await new Promise((resolve) => setTimeout(resolve, retryMs));
    }
  }
  try {
    return await task();
  } finally {
    await rm(lockPath, { recursive: true, force: true }).catch(() => undefined);
  }
}
