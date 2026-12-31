# ADR-0132 — One immutable pending snapshot for the review service

## Background

ADR-0079 made `PendingQueue` the single read model and ADR-0097 pulled the pending panel's interaction state into a headless state machine, but `PendingReviewService` (`src/pending-review.ts`) still kept six mutable fields — `listingItems`, `reviewItems`, `conflicts`, `listingLoaded`, `metaCache`, `summaryCache` — and wrote them one by one from `loadListing` and `reconcilePool`. A reader between two awaits could see rows from one load and a summary from another, and the rules deciding which side wins (a loaded listing follows the pool read rows, a failed read refills only an empty listing, a missing project keeps the summary) lived inside two async methods, so they could only be tested through the whole service with fake stores.

## Decision

- Add `src/pending-snapshot.ts` exporting the immutable `PendingSnapshot` value (listing rows, review items, conflicts, the loaded flag, metadata and summary) and an `emptyPendingSnapshot()` factory that gives every service its own arrays and summary.
- Every state change is a pure transition that returns a new snapshot: `snapshotWithListing`, `snapshotWithListingError`, `snapshotWithClearedListing`, `snapshotWithPoolRead`, `snapshotWithPoolFallback`, `snapshotWithoutProject`. `pendingSummaryFromRead` moves into the same module so the summary projection has one home.
- `PendingReviewService` keeps one `snapshot` field and replaces it with one assignment per transition; `listItems`, `meta`, `summary` and the action paths read from that field.
- Observable behaviour is unchanged: the same reads, the same metadata, the same summary and the same rows in every branch. The `PendingReview` interface keeps `refresh(ctx): Promise<void>`.

## Rejected options

- **Make `refresh` return the snapshot**: the interface is what the panel and its test fakes implement; changing its return type ripples through five test files and the panel wiring without adding behaviour a caller needs.
- **Keep the fields and add a version counter**: a counter detects a torn read after the fact; it does not stop one.
- **Put the transitions on the service as private methods**: the "which cache wins" rules would stay reachable only through a fully wired service, which is the testability problem being fixed.
- **Freeze the arrays inside the snapshot**: the queue items are read-only by type and never mutated by the service; deep freezing would copy arrays on every transition for no observed bug.

## Consequences

- One field holds the whole published view; each read takes one snapshot value, so `listItems`, `meta` and `summary` never mix rows from one load with a summary from another (two reads separated by an await still see two snapshots, as before).
- The transition rules have direct unit coverage in `test/unit/pending-snapshot.test.ts`, including that no transition mutates its input.
- `PendingReviewService` loses six fields and the interleaved assignments in `loadListing` and `reconcilePool`.
- The snapshot is the seam a future panel read model can consume without going through the service.
