# ADR-0065 — One write path and owner-token locks

> The deferred capture and provisional lock merge is amended by ADR-0080: both stores now call `acquireOwnerLock()` in `src/file-lock.ts`. The `dream-coordinator` lease stays separate.

## Background

Two data-loss paths remained after the phase-1 hooks landed. First, overwrite writes were split between direct `writeFile` calls and thirteen hand-rolled temporary-file-plus-rename helpers. A direct `writeFile` that fails midway can leave a truncated file where a complete one used to be; the stores then report that file as invalid instead of keeping the previous version. Second, both lock primitives judged a lock only by its age and removed it unconditionally in `finally`. A waiter that took over a stale lock could therefore have its own lock deleted by the original holder when that holder finished, and a holder that stayed inside a critical section longer than the stale window lost the lock to the next waiter even though it was still alive.

`src/file-lock.ts` (`withFileLock`, directory locks) and `src/store.ts` (`withLock`, file locks) are the two primitives every store uses. Both are shared across processes, and two plugin versions can run against one data directory during an upgrade, so the on-disk lock paths cannot change.

## Decision

- Every overwrite write goes through `atomicWrite(path, content)` in `src/file-lock.ts`: write a temporary file in the target directory, then `renameWithRetry` onto the target. Append-only logs (`changes.jsonl`, `debug.log`, `feedback/work-mode.jsonl`) stay appends.
- One lock primitive carries an owner token. A waiter may take over only a lock whose mtime is older than its stale window. While the holder works, a heartbeat refreshes the lock mtime. `finally` removes the lock only when the token read back is its own; an unreadable or tokenless lock is someone else's lock and is only taken over after the stale window.
- Lock paths and lock kinds stay exactly as they are: `withLock()` call sites use a lock file created with `open("wx")`, `withFileLock()` call sites use a lock directory created with `mkdir`. Two plugin versions sharing one data directory still exclude each other.

| Lock path | Kind | Used by |
| --- | --- | --- |
| `<entriesDir>.lock` | file | `entry-store`, the `bundle-transaction` resource lock |
| `reviews.lock` | file | `review-store` |
| `<path>.lock` | file | `provenance`, `usage`, `changes`, `config-writer`, `bundles.lock` |
| `<path>.lock` | directory | `dream-activity`, `dream-nightly`, `dream-session-end`, `work-mode-feedback` |
| `<lease>.ops` | directory | the `dream-coordinator` lease operation lock |

- Three specialised locks are not migrated in this phase: the `capture-store` `dream.lock` (600 s stale window, 30 s heartbeat), the `provisional-store` candidate lock, and the `dream-coordinator` lease. They already carry a token and a heartbeat; they stay as they are and can be merged later.

## Rejected options

- **A pid liveness check instead of a stale window**: not portable across hosts, and pids are reused, so a live pid proves nothing about the lock holder.
- **Never taking over a stale lock**: a crashed holder would block every later write until a person removed the file by hand.
- **An operating-system file lock**: Node ships no portable API, and `dependencies` would grow by one package for a problem a token already solves.
- **Only lengthening the stale window**: it moves the failure point but does not remove it; a critical section longer than any fixed window still loses the lock.
- **Merging the capture, provisional and coordinator locks into this phase**: their contracts differ (long stale windows, candidate quarantine, lease TTL), and changing all of them at once would make one release impossible to review.

## Consequences

- A failed replace leaves the previous file complete and valid; a rename failure can leave a `.tmp-` file behind, which the next write of the same path overwrites or the caller ignores.
- A holder that stays inside a critical section longer than the stale window keeps its lock through the heartbeat; a crashed holder is still taken over after the stale window.
- Steps 2.3 and 2.4 must ship in the same release: mixing the new holder with an old waiter, or the reverse, would make a takeover race worse rather than better.
- `src/dream.ts` still writes its report through a temporary file and a rename with an abort check between them; that site keeps its existing shape until a later phase.
