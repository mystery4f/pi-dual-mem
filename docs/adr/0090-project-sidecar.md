# ADR-0090 — One read/write seam for project sidecar JSON files

## Background

Five project-sidecar stores reimplemented the same persistence plumbing:
`SessionEndDreamStateStore` (`src/dream-session-end.ts`), `NightlyScheduleStore`
(`src/dream-nightly.ts`), `DreamProjectStateStore` (`src/dream-state.ts`),
`DreamProjectActivityStore` and `DreamRerunRequestStore` (`src/dream-activity.ts`).
Each `load` read a file and returned undefined for a missing file, invalid JSON
or a rejected shape; each `save` created the parent directory, took the
`<path>.lock` file lock, serialized pretty JSON with a trailing newline and
wrote it through `atomicWrite`; each `update`, `enqueue` or `restore` repeated
the same lock and read step. `SessionEndDreamStateStore` and
`NightlyScheduleStore` were near-verbatim copies, so a change to the
damaged-file policy, the write format or the lock path had to be repeated in
every store. `DreamProjectActivityStore.load` additionally merged every host's
marker file before returning the newest one.

## Decision

- Add `src/project-sidecar.ts` with one parser type and four helpers:
  - `readSidecar(path, parse)` owns file reading, JSON decoding and the
    damaged-file policy: a missing, unreadable, malformed or rejected file
    reads as `undefined`.
  - `writeSidecar(path, value)` owns parent-directory creation, the
    `<path>.lock` file lock and pretty-printed JSON with a trailing newline
    written through `atomicWrite`.
  - `updateSidecar(path, parse, update, options?)` owns directory creation, the
    `<path>.lock` file lock, the read-modify-write cycle and the write.
    `options.read` lets a caller supply a wider family read (the activity store
    reads every host's marker) while still writing only its own path.
  - `readSidecarFamily(paths, parse, prefer)` reads a caller-supplied
    host-scoped family, skips damaged members and keeps the value `prefer`
    picks.
- Move the five stores onto the seam. Their constructors, `configure`,
  `pathFor`, path layouts, validation and domain transitions stay on the store
  classes: `settleStale`, `updateActive` and `finish` on
  `DreamProjectStateStore`, `recordSettled` on `DreamProjectActivityStore`,
  `enqueue`, `restore` and `take` on `DreamRerunRequestStore` and the nightly
  schedule plan keep their public shape and behavior.
- `DreamManualRequestStore` stays out: its exclusive create through `link`, its
  claim through `rename` and its invalid-file quarantine sequence are a
  different contract from a read/lock/replace sidecar.
- The `DreamCoordinator` lease stays out per ADR-0080; it is a TTL lease with
  an operations lock, not a sidecar read/write store.

## Rejected alternatives

- **Keep the per-store copies and fix each separately**: every change to the
  damaged-file policy, the write format or the lock naming would still need up
  to five edits, and the two near-verbatim copies had already started from the
  same text.
- **Put host-scoped naming and merging inside the sidecar module**: the
  activity store's family is not the only sidecar layout, and the module would
  need to know about host slugs, project-key encoding and per-domain selection
  rules. The caller lists its family and supplies the comparator; the module
  owns reading and the damaged-member policy.
- **Move `DreamManualRequestStore` onto the seam**: its exclusive-create and
  claim semantics deliberately avoid the lock-and-replace path, so using
  `writeSidecar` would lose the one-winner enqueue and take behavior.
- **Fold the `DreamCoordinator` lease into this module**: the lease carries TTL
  state, heartbeat and ownership checks that ADR-0080 keeps separate.

## Consequences

- One implementation owns project-sidecar directory creation, locking, atomic
  replacement and the missing/malformed/rejected read policy; the stores only
  declare their paths and validators.
- `DreamProjectActivityStore` keeps its cross-host merge by passing the local
  and other host paths to `readSidecarFamily`, and passes the same family read
  to `updateSidecar` so a new local revision still follows the newest marker.
- On-disk paths, lock paths, JSON shape, pretty-print format and domain
  transition behavior are unchanged.
- `test/unit/project-sidecar.test.ts` covers missing, malformed and rejected
  reads, parent-directory and pretty-print writes, locked updates, concurrent
  update serialization, failed-update lock release and caller-supplied family
  reads. Existing store and scheduler tests keep proving each domain
  transition.
- `npm run verify` covers the change through typecheck, lint, English and docs
  checks, and the unit and integration suites.
