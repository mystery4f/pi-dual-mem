# ADR-0102 — Durable pending decisions and stale-copy healing

## Background

`ReviewStore.recordDecision`, `withdrawPending` and `finalizeApplied` removed the pending file before writing the decided record into the history directory. A crash or a failed write between those two steps left the item with no pending copy and no history record, so the decision was lost or the pending entry vanished. A crash after history was written but before the pending file was removed left a stale pending copy that looked like an active proposal and, when malformed, was reported as an unreadable review item. `PendingQueue` also counted such copies as invalid files.

## Decision

- `ReviewStore.commitDecisionLocked` writes the decided record into `history/` first and only then removes the pending file, so a failure leaves the pending item intact and a crash can at worst leave a stale copy behind.
- History is authoritative on every read: `readListing`, `getRawLocked` and `canonicalItemsSnapshot` hide pending entries whose id is already recorded in history; `getRawLocked` checks history before pending.
- A locked `listDetailed` read runs `removeStalePendingLocked` to delete pending copies whose id exists in history. Read-only listings never delete files.
- `PendingQueue` loads the history id set and skips any pending file whose id is in it, regardless of the file's `status` field, without incrementing `invalidFiles`.
- Overwrite protection is unchanged: deciding an item whose id is already in history still returns `E_STALE`.

## Rejected options

- **Delete pending first, then write history**: the current failure mode; a crash in between loses the decision.
- **Write history first and leave stale copies to the reader**: stale pending files stay on disk forever, appear in queue counts and can be mistaken for active proposals.
- **Count stale copies as invalid files**: they are an expected crash residue, not corruption; counting them would make every crash surface as a data error.
- **Trust the pending file's `status` to decide staleness**: a crash can leave the file untouched with `status: "pending"`; only the history id proves the item is decided.

## Consequences

- A crash between the two writes leaves a stale pending copy that reads ignore and the next locked listing removes.
- `PendingQueue` stays quiet about crash residue and no longer reports it as invalid.
- Regression tests cover a failed history write, a simulated history-written/pending-left crash state, and the queue's stale-id skip.
- `npm run verify` covers the change through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
