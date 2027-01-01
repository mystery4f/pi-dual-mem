# ADR-0137 — Status widget shows unread capture backlog

## Background

After ADR-0124 a completed dream run no longer archives the captures it scanned, so the number of active capture records kept for the 30-day retention window is a storage count, not a backlog. The folded status widget printed `capture N active`, where N was every active record; after a completed dream the widget kept showing the full active count, which readers took as unread backlog and reported as stale (for example 135 after a successful dream run).

The light checkpoint (`key = projectKey::light`, read through `readDurableDreamCheckpoint(directory, projectKey, "light")`) carries the session-end mode's read position in `captureCursor`: the newest capture a completed run scanned. `normalizeCheckpoint` derives a `captureCursor` from a legacy checkpoint's newest `lastScannedIds` id, so older checkpoints still report progress.

## Decision

- The status widget's capture field reports unread captures: active records that follow the light checkpoint's `captureCursor`, the same records a next light run would consider new. A completed run scans only records after its cursor (ADR-0124), so a cursor at the newest active record means zero unread even while older captures stay active; when no checkpoint or cursor exists, every active record counts as unread.
- `CaptureStore.counts(projectKey, window, cursor?)` computes `unread` in the same pass over the active records it already reads for `active` and `outsideWindow`, using the existing `recordsAfter` position logic (including archive lookup for a cursor id no longer active); `unread` equals the unread count `scanSnapshot` would report for that cursor. `active` and `outsideWindow` stay available to callers such as doctor and `/dual-mem status`, which keep reporting the storage active count.
- `readCaptureStatus` in `src/index.ts` reads the light checkpoint from `<dataDir>/dream-durable/<encoded project key>` and passes its `captureCursor` to `counts`. Because status refreshes are frequent, the cursor is cached per directory and project key for 15 seconds; a read error drops the cached entry and falls back to unread = active, and finishing a dream run clears the cache before the status refresh that follows.
- `formatCaptureDetail` in `src/status.ts` renders `capture N unread` only when unread is above zero, keeps the `N outside` field unchanged, and returns undefined when both are zero.

## Rejected options

- **Keep showing the active storage count and rename it**: the widget would still tell the reader that nothing was read after a completed dream, which is the complaint.
- **Read the full-mode checkpoint instead**: session-end runs use the light mode; showing full-mode progress would leave the same gap until a nightly run. Both modes share captures (ADR-0124), and the light checkpoint is the mode that advances during ordinary work.
- **Treat `lastAttemptCaptureIds` as the set of read captures**: that field holds only the ids scanned by the last terminal run; after ADR-0124 a successful run scans just the records after its cursor, so the next run's array shrinks to the new records and older still-active captures read as unread again.
- **Count unread with a second `readActive` pass**: doubles directory reads on every status refresh for no gain; `counts` already has the records in hand.
- **Drop the cache and read the durable JSONL on every refresh**: status refreshes on several hooks per session, and opening the JSONL storage each time is too heavy.

## Consequences

- After a light dream run completes, everything up to the cursor leaves the `unread` count, and the capture field disappears once nothing follows the cursor and nothing is outside the window; older active records stay active in storage (ADR-0124).
- The status value can lag an external session's checkpoint write by up to the 15 second cache TTL; the local dream path clears the cache immediately.
- `counts` returns an additional `unread` field; doctor and `/dual-mem status` keep using `active` and `outsideWindow`.
- Tests cover unread counting in `test/unit/capture-store.test.ts`, field formatting in `test/unit/status.test.ts`, and the light-checkpoint wiring on the widget in `test/integration/capture-scan.test.ts`; `test/support/dream-checkpoint.ts` seeds the durable checkpoint for integration tests.
