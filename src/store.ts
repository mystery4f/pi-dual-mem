/**
 * Shared result types and the file lock every store uses. The v2 single-file
 * `MEMORY.md` store lived here too; v3 replaced it with `EntryStore`, so only
 * the failure shape, the unavailable error and `withLock` remain.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, open, rm, stat } from "node:fs/promises";
import { dirname } from "node:path";

export const LOCK_WAIT_MS = 2_000;
export const LOCK_STALE_MS = 10_000;

export type MemoryFailureCode =
  | "E_CAPACITY"
  | "E_AMBIGUOUS"
  | "E_NO_MATCH"
  | "E_INVALID"
  | "E_MEMORY_UNAVAILABLE"
  | "E_LOCK_TIMEOUT"
  | "E_STALE"
  | "E_CONFLICT"
  | "E_NO_BUNDLE"
  | "E_QUARANTINED";

export interface MemoryFailure {
  readonly ok: false;
  readonly code: MemoryFailureCode;
  readonly message: string;
  /** 1-based numbered full candidate list, rendered as `1. - [category] content`. */
  readonly candidates?: string[];
}

export type MemoryResult<T> = { readonly ok: true; readonly value: T } | MemoryFailure;

export class MemoryUnavailableError extends Error {
  readonly code = "E_MEMORY_UNAVAILABLE" as const;
  readonly path: string;
  constructor(path: string, cause?: unknown, message?: string) {
    super(
      message ??
        `E_MEMORY_UNAVAILABLE: cannot read or write the memory file at ${path}. Check that the directory exists and is writable.`,
      cause === undefined ? undefined : { cause },
    );
    this.name = "MemoryUnavailableError";
    this.path = path;
  }
}

export class MemoryLockTimeoutError extends Error {
  readonly code = "E_LOCK_TIMEOUT" as const;
  constructor(path: string) {
    super(`Another session is writing the memory file at ${path}. Nothing was changed; try again.`);
    this.name = "MemoryLockTimeoutError";
  }
}

export function failure(code: MemoryFailureCode, message: string): MemoryFailure {
  return { ok: false, code, message };
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

export interface LockOptions {
  readonly waitMs?: number;
  readonly staleMs?: number;
}

export async function withLock<T>(
  lockPath: string,
  work: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  try {
    await mkdir(dirname(lockPath), { recursive: true });
  } catch (error) {
    throw new MemoryUnavailableError(lockPath, error);
  }
  const waitMs = options.waitMs ?? LOCK_WAIT_MS;
  const staleMs = options.staleMs ?? LOCK_STALE_MS;
  const deadline = Date.now() + waitMs;
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  while (handle === undefined) {
    try {
      handle = await open(lockPath, "wx");
      await handle.writeFile(
        `${process.pid}
${Date.now()}
`,
        "utf8",
      );
    } catch (error) {
      if (handle !== undefined) {
        await handle.close().catch(() => {});
        await rm(lockPath, { force: true }).catch(() => {});
        handle = undefined;
      }
      if (errorCode(error) !== "EEXIST") {
        throw new MemoryUnavailableError(lockPath, error);
      }
      const lockStat = await stat(lockPath).catch(() => undefined);
      if (lockStat && Date.now() - lockStat.mtimeMs > staleMs) {
        await rm(lockPath, { force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) throw new MemoryLockTimeoutError(lockPath);
      await sleep(50);
    }
  }
  try {
    return await work();
  } finally {
    await handle.close().catch(() => {});
    await rm(lockPath, { force: true }).catch(() => {});
  }
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
