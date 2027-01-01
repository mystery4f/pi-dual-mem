# ADR-0137 — Status widget shows unread capture backlog

## Background

After ADR-0124 a completed dream run no longer archives the captures it scanned, so the number of active capture records kept for the 30-day retention window is a storage count, not a backlog. The folded status widget printed `capture N active`, where N was every active record; after a completed dream the widget kept showing the full active count, which readers took as unread backlog and reported as stale (for example 135 after a successful dream run).

The only record of which active captures a mode already read is that mode's dream checkpoint: `DreamCheckpoint.lastAttemptCaptureIds` stores the capture ids attempted by the last terminal run of the mode. The light checkpoint (`key = projectKey::light`, read through `readDurableDreamCheckpoint(directory, projectKey, "light")`) is the session-end mode's read position.

## Decision

- The status widget's capture field reports unread captures: active capture records whose id is absent from the light checkpoint's `lastAttemptCaptureIds`. When no checkpoint exists or it has no `lastAttemptCaptureIds`, every active record counts as unread.
- `CaptureStore.counts(projectKey, window, attemptedIds?)` computes `unread` in the same pass over the active records it already reads for `active` and `outsideWindow`; passing no attempted set returns every active record as unread. `active` and `outsideWindow` stay available to callers such as doctor and `/dual-mem status`, which keep reporting the storage active count.
- `readCaptureStatus` in `src/index.ts` reads the light checkpoint from `<dataDir>/dream-durable/<encoded project key>` and passes the attempted id set to `counts`. Because status refreshes are frequent, the attempted id set is cached per directory and project key for 15 seconds; a read error drops the cached entry and falls back to unread = active, and finishing a dream run clears the cache before the status refresh that follows.
- `formatCaptureDetail` in `src/status.ts` renders `capture N unread` only when unread is above zero, keeps the `N outside` field unchanged, and returns undefined when both are zero.

## Rejected options

- **Keep showing the active storage count and rename it**: the widget would still tell the reader that nothing was read after a completed dream, which is the complaint.
- **Read the full-mode checkpoint instead**: session-end runs use the light mode; showing full-mode progress would leave the same gap until a nightly run. Both modes share captures (ADR-0124), and the light checkpoint is the mode that advances during ordinary work.
- **Count unread with a second `readActive` pass**: doubles directory reads on every status refresh for no gain; `counts` already has the records in hand.
- **Drop the cache and read the durable JSONL on every refresh**: status refreshes on several hooks per session, and opening the JSONL storage each time is too heavy.

## Consequences

- After a light dream run completes, every attempted capture leaves the `unread` count, and the capture field disappears once nothing is unread and nothing is outside the window; the stored active count is unchanged (ADR-0124).
- The status value can lag an external session's checkpoint write by up to the 15 second cache TTL; the local dream path clears the cache immediately.
- `counts` returns an additional `unread` field; doctor and `/dual-mem status` keep using `active` and `outsideWindow`.
- Tests cover unread counting in `test/unit/capture-store.test.ts`, field formatting in `test/unit/status.test.ts`, and the light-checkpoint wiring on the widget in `test/integration/capture-scan.test.ts`; `test/support/dream-checkpoint.ts` seeds the durable checkpoint for integration tests.
