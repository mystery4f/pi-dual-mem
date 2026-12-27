/**
 * Shared result types and the file lock every store uses. The v2 single-file
 * `MEMORY.md` store lived here too; v3 replaced it with `EntryStore`, so only
 * the failure shape, the unavailable error and `withLock` remain.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { withOwnerTokenLock } from "./file-lock.js";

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
  | "E_QUARANTINED"
  | "E_UNSAFE_CONTENT";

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

export interface LockOptions {
  readonly waitMs?: number;
  readonly staleMs?: number;
  /** Test seam for heartbeat timing; defaults to one third of the stale window. */
  readonly heartbeatMs?: number;
}
export async function withLock<T>(
  lockPath: string,
  work: () => Promise<T>,
  options: LockOptions = {},
): Promise<T> {
  return withOwnerTokenLock(lockPath, work, {
    kind: "file",
    waitMs: options.waitMs ?? LOCK_WAIT_MS,
    staleMs: options.staleMs ?? LOCK_STALE_MS,
    heartbeatMs: options.heartbeatMs,
    onTimeout: (path) => new MemoryLockTimeoutError(path),
    onAcquireError: (error) => new MemoryUnavailableError(lockPath, error),
  });
}
