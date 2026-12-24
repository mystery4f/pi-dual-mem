# ADR-0079 — Pending queue as the single pending read model

## Background

`src/pending-queue.ts` already read the three disk-backed pending sources (canonical review files, legacy proposal bundles and legacy provisional candidates), but the rest of the pending surface still projected that read several times:

- `src/pending-review.ts` constructed and read a `PendingQueue` at three sites: the recall adapter (`collectPendingRead` / `readRecallPending`), the live summary (`pendingSummaryFrom` / `readPendingSummary`) and the panel listing cache (`PendingReviewService.loadListing`).
- The three read adapters filtered and counted the same items again: recall filtered pending items into proposals, the summary rebuilt proposal ids and deduplicated local pending writes, and the listing projected the same read into queue items, bundle entries and metadata.
- `PendingReviewService` built the same plain review item through five private builders (`itemFromPendingWrite`, `itemFromQueuedBundle`, `itemFromBundleEntry`, `itemFromQueuedReview`, `itemFromReview`), each re-deriving state, labels, domains, risks and operations.
- `src/pending-bundles.ts` projected the same queue summary into `PendingMeta` and re-derived bundle state for sorting and entries.

Any new pending source or field therefore had to be threaded through three read projections, three summary paths and five item builders, and the copies could drift.

## Decision

- `PendingQueue` owns one canonical pending item shape and one summary computation.
  - `PendingQueue.read(projectKey, options)` accepts the session's `PendingWrites` and, for the panel listing, the `ReviewStore` listing items already read by the caller. It returns one canonical item list and one `PendingQueueSummary`.
  - The summary is computed once in `PendingQueue`: per-disk-origin counts (`canonical`, `legacy-bundle`, `legacy-provisional`) keep their existing labels, `shared` is the disk pending count, `local` is the deduplicated count of local session writes whose ids are not already pending on disk, and `total` is their sum. Invalid-file, skipped-file, provisional-refused, quarantine and error accounting stay in the same summary.
  - The canonical item shape carries the raw recall fields plus the precomputed panel fields (`state`, display title and summary, domains, source label, source metadata, operation target/scope/diff, pending origin, provenance and proposal-only marker). One conversion helper per source lives in `PendingQueue`, including the review-item overlay for a matching legacy bundle entry.
  - `PendingQueue.localRead(pendingWrites)` provides the same canonical item list and summary for the session-only fallback when the project key or config is unavailable or the disk read fails.
- `src/pending-review.ts` keeps its public functions and return shapes unchanged, but they are now thin adapters:
  - `readRecallPending` / `collectPendingRead` map the canonical pending items to `RecallPendingProposal` (with the three disk origin labels preserved).
  - `readPendingSummary` maps the canonical summary to `PendingSummary`.
  - `PendingReviewService` stores the single canonical read result for its listing cache and maps it to `PendingReviewItem` through one adapter. `loadListing` passes the review listing into the queue read so review history, bundle entries and pending writes are ordered, merged and deduplicated in one place; `listItems` no longer re-filters or re-counts. Actions, the review lock, stale handling and the bundle transaction flow remain in `PendingReviewService`.
- `src/pending-bundles.ts` re-exports the moved bundle state, metadata and bundle-ordering helpers from `PendingQueue`, and `loadPendingBundleReview` uses the same queue read and summary projection instead of a parallel summary projection.
- The read path stays read-only: `PendingQueue` never takes a lock, writes files or runs migration. `ReviewStore.migrate` remains where it is, and `PendingReviewService` still calls `ReviewStore.listDetailed` for its review listing and actions.

## Rejected alternatives

- **Leave the three read sites and add fields to each**: the next pending field or origin would still need changes in three projections and three summary paths, and the five item builders would keep diverging.
- **Put the canonical item shape in `pending-review.ts` and have `PendingQueue` return raw records**: that keeps the dependency pointing the wrong way and forces the queue to expose source-specific records, so the builders would move rather than collapse.
- **Make `PendingQueue` read `ReviewStore` directly**: `ReviewStore.listDetailed` migrates and takes the review lock, which would break the read-only contract of recall, doctor and summary reads. The service passes its already-read review items in instead.
- **Compute the summary in the callers from the canonical item list**: local-write deduplication depends on the disk pending ids and the shared/local split is a queue concern; recomputing it outside the queue would reintroduce the second counting path.
- **Drop legacy origin labels or quarantine counts when normalizing**: callers, the recall tool and the panel rely on the `canonical`, `legacy-bundle` and `legacy-provisional` labels and on quarantine accounting in the summary and metadata; those fields stay in the canonical item and summary.

## Consequences

- One definition of a pending item and one summary computation live in `src/pending-queue.ts`; `src/pending-review.ts` keeps only public output adapters, actions and orchestration.
- `src/pending-review.ts` no longer contains the five private item builders; `src/pending-bundles.ts` no longer owns bundle state derivation or summary projection.
- Public function signatures and return shapes of `readRecallPending`, `readPendingSummary`, `loadPendingBundleReview` and the `PendingReview` interface are unchanged.
- Existing coverage in `test/unit/recall-pending.test.ts`, `test/unit/pending-review.test.ts`, `test/unit/pending-bundles.test.ts`, `test/unit/pending-tool.test.ts` and the pending integration tests continues to prove the recall, summary, listing, metadata and action contracts.
- `npm run verify` covers typecheck, lint, the English check, docs checks and the unit and integration suites.
