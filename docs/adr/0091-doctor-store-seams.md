# ADR-0091 — Doctor checks through read-only store inspection seams

## Background

`runDoctor` in `src/doctor.ts` was a read-only health check, but it knew the
on-disk shape and path layout of several stores itself:

- `checkEntries` rebuilt the profile, global, active shared and self entry
  directories from the config instead of asking the domain layout for them.
- `checkSidecars` listed and parsed host-scoped usage JSON, and rescanned the
  quarantine directory with its own record-shape test, while
  `UsageStore` and `QuarantineStore` already owned those paths and formats.
- `checkReviews` listed review pending/history files and provisional active
  files itself, duplicating `isReviewItem` plus a provisional status-string
  check.
- `checkCoordinator` re-parsed the lease JSON and repeated the field checks
  that `DreamCoordinatorStore` already used when loading a lease.

Any schema or path change therefore had to be copied into doctor as well, and
doctor could drift from the stores while still looking healthy.

## Decision

- Deepen the existing stores with read-only inspection seams instead of adding
  a separate diagnostics module:
  - `UsageStore.inspect()` returns each host-scoped/legacy usage file with
    `ok`, `damaged` or `unreadable` status plus the read error text.
  - `QuarantineStore.inspect()` returns either a directory read failure or the
    sorted paths of JSON files that are unreadable or fail record inspection.
  - `DreamCoordinatorStore.inspectLease(projectKey)` distinguishes `missing`,
    `unreadable`, `damaged` and `ok` and returns the parsed lease only for the
    valid shape.
  - `ProvisionalStore.listDetailed(projectKey)` returns readable candidates
    alongside unreadable/malformed active files, and a directory read failure
    as one invalid directory entry.
  - `ReviewStore.listDetailed(projectKey, { readOnly: true })` reuses the
    canonical invalid-file listing without migration, legacy sync or project
    locking.
- Give `DomainLayout` a read-only `librariesFor(projectKey)` and
  `legacyLayout(projectKey)` view: it constructs the same self/shared stores
  and legacy paths that `resolve()` uses, but never resolves a workspace and
  never runs legacy migration. `DomainStores.inspectLibraries(projectKey)`
  adds profile/global in the same order as `resolveAll()`, and both methods
  share that ordering helper. Config-to-layout/store construction lives in
  `domainLayoutOptions`, `domainStoresOptions` and `createDomainStores`.
- Rewrite the doctor checks to consume those seams. Report messages, statuses,
  paths, next-step commands, finding caps and the read-only guarantee stay
  unchanged. The seams keep the doctor's existing shallow readability checks
  where they intentionally differ from stricter store parsing so existing
  findings do not change.
- Test doctor with fake stores that return damaged/unreadable shapes, and add
  direct seam tests for each store; filesystem fixtures remain for cases that
  prove real file behavior and the no-write guarantee.

## Rejected alternatives

- **Keep doctor's private parsers and only extract a shared constants module**:
  the shapes and path formulas would still have two implementations, so a
  schema edit could silently leave doctor checking the old layout.
- **Call `DomainStores.resolveAll()` or `ReviewStore.listDetailed()` directly
  from doctor**: both paths run legacy migration/sync and write files or
  acquire locks, breaking the doctor's read-only contract and hiding a pending
  legacy layout it is meant to report.
- **Add `src/doctor-checks.ts` or per-store inspection modules**: the stores
  already own their paths and record shapes; another module would only move
  the duplication.
- **Make inspection throw on the first damaged file**: doctor must count all
  damaged files and report the first path, so each seam returns a complete
  inspection result instead of failing fast.

## Consequences

- Path formulas and record-shape checks for usage, quarantine, coordinator
  leases, provisional active files, review items and domain libraries live in
  the owning store/layout modules.
- `/dual-mem doctor` keeps its exact report text and remains read-only,
  including in the presence of legacy layouts or broken canonical files.
- Store seam tests cover missing, damaged, unreadable and valid states;
  doctor unit tests cover fake damaged/unreadable store results without
  creating files.

## Acceptance links

- Doctor fake-store and read-only checks: `test/unit/doctor.test.ts`,
  `test/integration/doctor.test.ts`.
- Usage and quarantine inspection seams: `test/unit/usage.test.ts`,
  `test/unit/quarantine.test.ts`.
- Coordinator lease inspection: `test/unit/dream-coordinator.test.ts`.
- Provisional detailed listing: `test/unit/provisional-store.test.ts`.
- Review read-only detailed listing: `test/unit/review-store.test.ts`.
