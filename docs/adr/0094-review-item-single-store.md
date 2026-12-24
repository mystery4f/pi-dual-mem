# ADR-0094 — Finish the ReviewItem v2 migration with one canonical store

## Background

ADR-0040 introduced the canonical `ReviewItem` v2 model and `ReviewStore` under
`<dataDir>/reviews/<encoded-key>/`, but left the legacy provisional candidate
store (`<dataDir>/provisional/<key>/active|archive`) and legacy proposal bundle
store (`<dataDir>/provisional/<key>/bundles/active|archive`) as live writable
stores. Dream admission, bundle transactions and pending review kept writing
those legacy files, while `ReviewStore.listDetailed` re-mirrored them into the
canonical directories through `syncLegacyLocked` on every read. Each pending
surface therefore juggled three disk origins, and legacy state could overwrite
or diverge from canonical decisions.

## Decision

- `ReviewStore` is the single canonical read and write store for review items,
  including dream candidates, proposal bundles and their decisions. ADR-0040's
  split ownership of canonical items and legacy live stores is superseded.
- `ReviewStore` owns canonical candidate operations (`saveCandidate`,
  `listCandidates`, `candidateCounts`), bundle operations (`saveProposalBundle`,
  `listProposalBundles`, `finalizeCommittedBundle`) and bundle transaction
  journals/locks (`withTransactionLock`, `writeJournal`, `readJournal`,
  `listJournalPaths`, `removeJournal`, `journalDir`). Existing atomic writes,
  immutable decision validation, review project lock and transaction journal
  formats are unchanged.
- Dream admission writes candidates through `ReviewStore.saveCandidate`; a
  candidate is executable only when its id matches the deterministic
  `provisionalCandidateId(projectKey, signature)` invariant, preserving the old
  fail-closed behavior for canonical-only review items without an executable
  pending write.
- Bundle transactions (`createBundleProposal`, `confirmBundle`,
  `rejectBundle`, `withdrawBundle`, `applyBundleImmediately`) stage, read,
  update and finalize canonical review items through `ReviewStore`. Transaction
  recovery finalizes a committed journal by recording the confirmed decision on
  a still-pending bundle item (idempotent when already applied). The bundle
  transaction lock path moves under the canonical review root as
  `bundle-transaction.lock`; journal files remain at
  `<dataDir>/transactions/<encoded-key>/` for compatibility.
- Pending review confirms and rejects canonical items directly. Shared pending
  writes are reconciled from canonical candidate views and record their
  decisions through `ReviewStore`; `PendingReviewService` no longer takes
  legacy store dependencies.
- `ProvisionalStore` and `BundleStore` are retired as writable classes.
  `src/provisional-store.ts` and `src/bundle-store.ts` keep the domain types,
  signature/fingerprint helpers and read-only readers for the retired legacy
  layouts. Legacy files are read only by the one-time fail-closed migration and
  by read-only surfaces on workspaces that have not been migrated yet.
- The one-time migration still reads legacy candidates and bundles once,
  preserves ids, statuses, signatures and operations, fails closed on corrupt
  or conflicting inputs without touching legacy files, and writes the
  `migrated-v2.json` marker. `syncLegacyLocked` is removed: subsequent list
  calls never re-mirror legacy files or overwrite canonical decisions.
- `PendingQueue` reads canonical pending items as the authoritative source and
  only falls back to read-only legacy readers before the migration marker
  exists. Once migrated, item origins and `byOrigin` counts report `canonical`
  for migrated data and legacy copies are ignored; pre-migration read-only
  surfaces keep accurate `legacy-bundle` and `legacy-provisional` labels.
- `PendingQueue` reports unreadable canonical pending files as invalid items,
  and keeps scanning canonical pending bundle text for quarantine rules so
  panel labels and block messages stay the same.
- Doctor inspects canonical review items and journals through `ReviewStore`
  and retains read-only legacy file diagnostics through the pure readers.

## Rejected alternatives

- **Keep `syncLegacyLocked` as a compatibility bridge**: it rewrites canonical
  state on every list, races with immutable decisions and preserves the three-
  origin problem that ADR-0040 was meant to remove.
- **Delete legacy files during migration**: migration is intentionally
  read-only toward legacy inputs so a failed or interrupted upgrade never loses
  user data; the marker makes the copy idempotent and later reads ignore the
  legacy directories.
- **Keep thin writable wrappers for `ProvisionalStore` and `BundleStore`**:
  wrappers would keep two write APIs and two storage layouts alive, with
  different locking and recovery guarantees. Keeping only read-only readers
  leaves one canonical write path.
- **Give bundle transactions a separate bundle storage root**: bundle items,
  single candidates and decisions must share one id namespace and one
  decision immutability rule; keeping them in `ReviewStore` makes confirm,
  reject and withdraw serialize on the same project lock.
- **Require a new `ReviewItem` schema field for candidates**: deterministic
  candidate ids and signatures already identify executable candidates without
  changing schema 2.

## Consequences

- New dream candidates, staged bundles and all decisions live only under
  `reviews/<encoded-key>/{pending,history}/`; pending panels, recall,
  `dream_list_candidates` and doctor read one canonical store.
- Legacy provisional/bundle files remain on disk untouched after migration and
  can be archived or removed manually; they no longer affect pending lists or
  decisions once migrated.
- Pending review, bundle transaction, dream admission, migration and doctor
  tests exercise canonical storage; migration tests cover legacy files on disk
  to canonical output and idempotent re-runs.

## Acceptance links

- Canonical ReviewStore model, decisions, migration, candidates, bundles and
  journals: `test/unit/review-store.test.ts`,
  `test/unit/provisional-store.test.ts`.
- Bundle transactions, crash recovery and rollback:
  `test/unit/bundle-transaction.test.ts`.
- Pending review actions, metadata, reconciliation and error handling:
  `test/unit/pending-review.test.ts`, `test/integration/pending-bundle-panel.test.ts`.
- Pending queue origins and read-only legacy fallback:
  `test/unit/recall-pending.test.ts`, `test/unit/pending-bundles.test.ts`,
  `test/unit/pending-tool.test.ts`.
- Dream admission and concurrency: `test/unit/dream-admission.test.ts`,
  `test/integration/dream-concurrency.test.ts`, `test/unit/dream-proposals.test.ts`,
  `test/unit/dream-recovery.test.ts`, `test/integration/dream.test.ts`.
