# ADR-0124 — Keep captures active until retention cleanup and track a read position per dream mode

## Background

Every dream run used to archive the active T0 captures it scanned. Session-end
(`light`) and nightly (`full`) share the same active capture directory, so whichever
mode ran first removed the raw conversation material before the other mode could
curate it. A completed run with no new candidates also still moved captures out of
the active window.

The two modes need independent progress through the same active stream: a light
run should not hide captures from a following full run, and a mode should not
re-read captures it has already processed. Archiving is a storage-lifecycle
operation, not a consequence of reading.

## Decision

- A completed dream run no longer archives scanned captures. `CaptureStore` keeps
  `archive()` for explicit cleanup and legacy recovery, and adds
  `archiveExpired(projectKey, now?, signal?)`, which moves active records whose
  `createdAt` is older than the fixed `CAPTURE_RETENTION_MS` window (30 days) into
  `archive/`. Retention cleanup runs at the start of every dream run under the
  project dream lock, before scanning. Failed moves stay active and are retried by
  the next cleanup. There is no new configuration key for retention.
- Each mode's checkpoint is its read position. `DreamCheckpoint` gains
  `captureCursor?: { id: string; createdAt?: string }`; the existing mode storage
  keys stay unchanged (`full` uses `projectKey`, `light` uses
  `projectKey::light`). A completed run records the newest scanned record as its
  cursor when it scanned at least one capture; an empty-window or explicit-request
  run keeps the previous cursor.
- `normalizeCheckpoint` derives a missing `captureCursor` from the newest
  `lastScannedIds` entry, so upgrading an existing checkpoint does not reset either
  mode's read position. Legacy `pendingArchive` recovery still runs once before
  scanning and is unchanged.
- `scanSnapshot(projectKey, signal?, window?, after?)` returns the earliest
  `capture.window` active records that follow the mode cursor, so a backlog larger
  than the window drains over successive runs instead of skipping older records.
  When a cursor has no persisted `createdAt` (a legacy checkpoint), its `createdAt`
  is resolved from the active records or archive by id, with an id-order fallback
  when the cursor record no longer exists. `total` stays the active record count and
  `outsideWindow` counts unread records beyond the returned window.
- Because nothing is consumed by reading, completed run records and notices report
  `consumed: 0` and keep `remaining` as the active record count. `lastScannedIds`
  continues to record the ids scanned by the last run.

## Rejected options

- **Keep archive-on-read and copy records for the other mode**: duplicates storage
  and still lets one mode consume the shared active stream.
- **Store a separate cursor file per mode**: adds a second persistence store beside
  the checkpoint that already exists per mode, with extra write-order and recovery
  paths. The checkpoint is the natural single read position.
- **Reuse `lastSuccessAt` as the cursor timestamp**: a capture appended between
  snapshot and completion can be newer than the run's first scan but older than the
  completion time, so it would be skipped on the next run.
- **Make retention configurable**: issue #114 explicitly excludes new configuration
  keys; a fixed 30-day window covers cleanup without another setting to validate and
  document.

## Consequences

- Active captures stay in the scan window until they age past 30 days; both modes
  can see the same records independently and each advances only its own cursor.
- The existing 10,000-active-record cap still bounds the buffer if more records
  arrive within the retention window; appends beyond the cap are rejected as before.
- Upgrading does not lose either mode's progress: a legacy checkpoint without
  `captureCursor` starts after its newest `lastScannedIds` record. Existing
  checkpoints with `pendingArchive` still complete recovery on their next run.
- Existing tests that expected a completed run to archive scanned captures are
  updated to assert they remain active; new unit coverage exercises cursor windows,
  archive resolution, retention cleanup, independent mode positions, and legacy
  checkpoint migration, backlog draining across runs, and explicit-request runs keeping the cursor.
