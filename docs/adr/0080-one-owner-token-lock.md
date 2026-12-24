# ADR-0080 — One owner-token lock implementation

## Background

ADR-0065 unified the generic file and directory owner-token locks in `src/file-lock.ts` and deferred three specialised locks: the `capture-store` project dream lock, the `provisional-store` per-candidate lock, and the `dream-coordinator` lease. Two of the deferred locks duplicated the same owner-token mechanics: exclusive creation, a JSON token payload, stale-window takeover through a rename quarantine with put-back, token-checked release, and for the dream lock a heartbeat and `verify()`.

The copies drifted. The provisional lock put a quarantined fresh lock back with a plain `rename` onto the lock path, which could overwrite a lock another waiter had just created; the capture lock re-created the lock with `open("wx")` and copied the raw body instead of hard-linking the quarantined file; and stale reclaim handled a lock that vanished between the check and the rename differently in each copy. Every takeover or release fix had to be made in three places.

## Decision

- `src/file-lock.ts` exposes `acquireOwnerLock(lockPath, options)` returning a handle `{ verify(), release() }`. `withOwnerTokenLock()` remains the callback wrapper and is built on the same function. One implementation owns token generation, exclusive file or directory creation, the default payload, stale takeover with a rename quarantine, the non-clobbering put-back (hard link for files, rename for directories), the token-checked heartbeat for long-lived leases, `verify()` and token-checked release.
- Options cover the lease shape and timing: `staleMs`, `heartbeatMs`, `payload`, `longLived`, `kind`, plus the wait and error seams (`waitMs`, `retryMs`, `maxAttempts`, `mkdir`, `onTimeout`, `onAcquireError`) needed to keep every caller's existing timing and error contract. A long-lived lease runs a token-checked heartbeat that refreshes the mtime; a short-lived lease skips it. `maxAttempts` keeps the capture dream lock's two-attempt immediate contention result without waiting.
- `capture-store` `acquireDreamLock()` calls `acquireOwnerLock()` with `kind: "file"`, `staleMs: CAPTURE_LOCK_STALE_MS` (600 s), `heartbeatMs` defaulting to `CAPTURE_LOCK_HEARTBEAT_MS` (30 s), `longLived: true`, `maxAttempts: 2`, and its payload fields `{ v: 2, token, pid, hostname, sessionId, startedAt }` with no trailing newline.
- `provisional-store` `withCandidateLock()` calls `acquireOwnerLock()` with `kind: "file"`, `staleMs: 30_000`, `waitMs: 5_000`, `retryMs: 10`, `longLived: false`, and the default payload `{ token, pid, createdAt }` with a trailing newline.
- Lock paths (`captures/<key>/dream.lock`, `provisional/<key>/active/<id>.json.lock`), lock kinds, payload fields, stale windows and acquisition behavior stay unchanged, so two plugin versions sharing one data directory still exclude each other.
- Focused coverage in `test/unit/file-lock.test.ts` exercises `acquireOwnerLock()` directly for stale takeover and payload fields, `verify()` after takeover, idempotent token-checked release, concurrent stale takeover without quarantine leftovers, and short-lived leases without a heartbeat, alongside the existing `reclaimStaleLock()`, `withLock()` and `withFileLock()` cases.

## Rejected alternatives

- **Keep the two near-copies and fix each separately**: every takeover or release bug would still need three edits, and the provisional restore's rename onto the lock path can clobber a lock another waiter created.
- **Give every store the same fixed payload and timing constants**: changing payload fields would break readers in mixed plugin versions during an upgrade, and changing the stale windows or contention behavior would alter capture and provisional store semantics.
- **Change lock paths or lock kind to fit one implementation**: two plugin versions sharing a data directory would stop excluding each other.
- **Fold the `dream-coordinator` lease into this lock**: that lease carries TTL state and an operations lock, which is a different contract; ADR-0065 deferred it and it stays separate until its own change.
- **Replace the capture payload with the default fields**: dropping `v`, `hostname`, `sessionId` and `startedAt` would change the on-disk lock format that other versions and diagnostics read.

## Consequences

- One live-lease implementation lives in `src/file-lock.ts`; `capture-store` and `provisional-store` supply only their payload fields and timing constants.
- On-disk lock paths, payload fields, stale windows and heartbeat intervals are unchanged, and mixed plugin versions still exclude each other.
- `reclaimStaleLock()` treats a lock that vanished (`ENOENT` on rename) as reclaimable and restores a moved fresh lock without clobbering a new owner (hard link for file locks, rename for directory locks).
- The `dream-coordinator` lease remains outside this module as recorded in ADR-0065.
- `npm run verify` covers the merge through typecheck, lint, English and docs checks, and the unit and integration suites.
