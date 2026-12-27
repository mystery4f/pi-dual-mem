# ADR-0109 — Pending lifecycle: derived expiry, system withdrawal and batch withdraw

## Background

Pending review items had no lifecycle. A proposal staged by dream stayed in `reviews/<encoded key>/pending/` forever, the real store held pending items eight days old, and nothing on the status bar or in `/dual-mem pending` showed how old the backlog was. The product direction asks for a pending queue where nothing sits unprocessed past seven days but where expiry creates no rejection side effect: marking an expired item rejected would feed it into `recentRejections()` and tell later dream rounds that the user rejected the proposal, so dream would stop proposing it again.

## Decision

- **Expiry is derived, never stored.** No new field goes into `ReviewItem` or the review state files. The expiry time is `createdAt + pending.expireDays`, where `pending.expireDays` is a user-level config key (default `7`, positive integer) registered in `src/config-catalog.ts`, `pi-dual-mem.schema.json`, the config panel and the docs. Changing the configured value changes which pending items read as expired without a migration.
- **Expired pending items read as system-withdrawn.** `src/pending-expiry.ts` defines `expireReviewItem`: a record whose `status` is `pending` and whose derived expiry time has passed projects to `status: "withdrawn"` with `decision: { outcome: "withdrawn", by: "system", reason: "expired", at: <expiry time> }`. `ReviewDecisionActor` gains `system`, and `isReviewItem()` accepts a system withdrawal; `recordDecision()` still refuses any system actor and still limits persisted withdrawals to the dream source.
- **Expiry happens on read with zero writes.** `ReviewStore` applies the projection in `readListing()`, `getRawLocked()` and `canonicalItemsSnapshot()`; `PendingQueue` applies it to canonical pending files and legacy pending bundles and candidates. Listing or loading an expired item leaves every file byte-identical: the pending file stays where it is, no history record is written and no marker or sidecar appears. `listDetailed()` reports expired items in the projected `history` list, so pending counts, recall, `dual_mem_list_pending`, doctor and the panel exclude them.
- **Expiry never touches decided history.** The projection only fires for records whose stored `status` is `pending`; applied, rejected, refused and withdrawn records keep their status, decision and timestamps.
- **Zero rejection side effects.** Expired items carry outcome `withdrawn`, not `rejected` or `refused`, so `recentRejections()` ignores them and no rejection fingerprint is produced. They are excluded from rejection feedback exactly like dream withdrawals (ADR-0062).
- **Scope of expiry.** Persisted pending review items (canonical pending files and legacy pending bundle/candidate sources) expire. Process-local pending writes in `PendingWrites` keep their in-process lifecycle and are not projected as withdrawn.
- **Batch confirm and withdraw in the panel.** The pending panel already supports marked-card actions (`Space` mark, `a` mark all, `c` confirm, `x` reject); `w` now withdraws marked pending items through `PendingReview.withdraw()`. Hints keep the focused-item group (`current: y confirm · r reject`) separate from the marked-items group (`marked: Space mark · c/x/w batch`). Withdrawing a dream-owned review item records the existing dream withdrawal (`withdrawPending()` or `withdrawBundle()`), delivering an outcome with no rejection feedback; withdrawing a local pending write discards it without running its reject hook. Conflict rows must be resolved before withdrawal.
- **Oldest pending age is visible.** `PendingQueueSummary` and `PendingSummary` carry `oldestPendingDays` (omitted when zero); the status bar folded pending segment and expanded action row append `· oldest <N>d`, and the pending panel title appends `oldest <N>d` for cards in state `pending`. `formatPendingSummary()` keeps the existing `pending: N (shared X · local Y)` text and only appends the age when nonzero.

## Rejected options

- **Store an `expiresAt` field on `ReviewItem`.** A stored timestamp drifts from the configured `pending.expireDays`, needs a migration for existing items, and writes during listing if refreshed.
- **Persist the withdrawn transition on load.** Reading is shared by status bars, doctor, conflicts, recall and other sessions; a read that writes races Syncthing and breaks the read-only listing contract (ADR-0106). A persisted write also cannot be made without touching the pending file during ordinary refresh.
- **Mark expired items rejected or refused.** That is a rejection fingerprint: dream receives it through `recentRejections()` and stops proposing the same fact, and the audit mislabels a system timeout as a user or policy decision.
- **Expire decided history records too.** Decisions are immutable audit records by design; a helper that rewrites old applied or rejected records would destroy the audit trail.
- **Only hide expired items in the pending panel.** The status bar, `/dual-mem status`, recall and `dual_mem_list_pending` read the queue, not the panel; deriving expiry only in the UI would leave stale counts everywhere else.
- **Delete or tombstone expired pending files on read.** Deleting loses the proposal and races concurrent readers and Syncthing; a tombstone write is a write on read by another name.

## Consequences

- Pending counts, pending ids, recall proposals, doctor findings and the panel exclude items older than `pending.expireDays`; with the default seven days the oldest pending age displayed is bounded by that policy.
- Expired items are still auditable as `withdrawn` by `system` with reason `expired` when history is included or the store is inspected directly; no rejection feedback reaches dream.
- `/dual-mem pending` can confirm (`c`), reject (`x`) or withdraw (`w`) all marked cards in one batch, and the hint line keeps focused-item keys apart from marked-item keys.
- `pending.expireDays` is a new user-level config key; existing configs keep working with the default `7`, and the schema, catalog, config panel, READMEs, usage guide, persistence architecture notes and skill text list it.
- Unit tests in `test/unit/pending-lifecycle.test.ts`, `test/unit/pending-panel.test.ts`, `test/unit/pending-review.test.ts`, `test/unit/review-store.test.ts`, `test/unit/config.test.ts` and `test/unit/config-schema.test.ts` cover derived expiry, zero writes, no rejection feedback, untouched history, oldest-age rendering, config validation and batch withdraw.
- `npm run verify` covers the change through typecheck, lint, the English gate, docs and command checks, and the unit and integration suites.
