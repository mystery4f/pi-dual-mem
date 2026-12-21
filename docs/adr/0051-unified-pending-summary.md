# ADR-0051 — Unified pending summary and removal of dream progress snapshots

## Background

Pending proposals live in several stores: the canonical review queue (`reviews/<project>/pending`), legacy proposal bundles (`provisional/<project>/bundles/active`), and the legacy provisional candidate pool (`provisional/<project>/active`). Session-local pending writes live in memory. Different surfaces count these sources differently:

- The status widget combines `pendingWrites` with `readRecallPending` (canonical + legacy bundle + legacy provisional), so its folded count matches the pending review panel.
- Dream progress, shared dream state, dream view, and the dream journal store a snapshot from `readPendingTally`, which only reads the legacy provisional pool plus session-local writes. It misses bundle and canonical proposals and goes stale after the run ends.
- `/dual-mem status` prints only `pendingWrites`, and the pending panel meta line prints the legacy provisional pool's pending count again.

A screenshot showed the status bar reading `pending 2` while the dream progress card read `pending 0 (shared 0 · local 0)`. Both labels said pending, but only the status bar counted every actionable proposal.

## Decision

- Define one live summary type, `PendingSummary { total, shared, local }`:
  - `shared` is the number of deduplicated project-level pending proposals returned by `readRecallPending` (canonical first, then legacy bundles, then legacy provisional candidates).
  - `local` is the number of deduplicated session-local pending writes whose ids are not already in the project proposals.
  - `total` is `shared + local`.
- Add `readPendingSummary` as the single live counter used by the status widget, `/dual-mem status`, dream reports, and backlog warnings. It falls back to the in-memory queue counts when the project key or config is unavailable.
- Doctor's pending-review warning uses the same summary while still scanning raw review and provisional files for unreadable entries.
- Status widget:
  - Folded: `pending <total>` when non-zero.
  - Expanded: one `pending: N (shared X · local Y)` segment (or `pending: 0`); remove the separate `shared N` / `local N` segments and the per-source breakdown.
  - Superseded: the status widget no longer shows a `legacy refused N` action; refused provisional candidates stay in `/dual-mem status` and the pending panel meta line.
- `/dual-mem status`:
  - Use the same `PendingSummary` line; remove the old `session pending ... · shared ... · local ...` line.
  - Capture line shows only `active` and `outside window`; print `legacy refused: N` separately when the provisional pool has refused candidates.
  - Backlog warning uses `PendingSummary.total`.
- Remove pending snapshot fields from dream progress and history:
  - Remove `pending`, `pendingShared`, and `pendingLocal` from `DreamProgress`, `DreamProjectCounts`, `DREAM_PROGRESS_COUNT_FIELDS`, `DreamViewProgress`, `PROGRESS_NUMBER_FIELDS`, shared-state projection, dream progress widget, dream view panel, debug logs, and `DreamJournalRun` normalization/rendering/handoff.
  - Dream progress and historical dream view no longer display pending counts; the live status widget and pending panel are the authoritative pending views.
- Dream reports compute a fresh `PendingSummary` when the report is written and print `- pending: N / maxPending (shared X · local Y)`.
- Pending panel:
  - Keep the header's pending card count as the panel-local count.
  - Drop the provisional pending count from the meta line; show `legacy refused N` and quarantine status instead.
  - Use the pending card count for the backlog warning.
- Remove `PendingTally`, `readPendingTally`, `countPendingReviewExtras`, the source-breakdown signature of `formatPendingSummary`, `CaptureCounts.pending`, and `PendingMeta.provisionalPending`. Keep `pendingCounts` only where queue reconciliation still needs origin counts.

## Rejected options

- Relabel the dream progress snapshot as historical: still duplicates the live count and invites the same comparison.
- Make the dream progress widget poll the live pending queue: historical dream view is project-scoped and should not read another project's current queue.
- Keep three fields (`pending`, `pendingShared`, `pendingLocal`): redundant with `total = shared + local`, and the snapshot is removed.
- Count only the legacy provisional pool: misses canonical review items and proposal bundles.

## Consequences

- Every pending count shown to the user comes from one live summary; no surface can report a different total.
- Dream progress and history become simpler and never show stale pending numbers. Reports keep an end-of-run pending snapshot for diagnostics.
- Old shared dream state and journal files containing the removed fields are ignored by normalization; no migration is needed.
- Tests and docs that asserted the removed fields or lines must be updated.
