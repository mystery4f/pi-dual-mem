# ADR-0130 — Pending trigger claim scope

## Background

ADR-0100 split the pure planner `planPendingTrigger` out of the trigger machinery: the planner returns `claims: { manual, rerun }`, and the caller in `src/dream-triggers.ts` takes the claimed request off each queue. Between the take and the moment a run owns the requests, five separate failure branches lived in `runPendingTriggers` — an incomplete take, a shutdown, a lost lease, a busy runtime and a refused start — each calling `restoreTriggerClaims(manualRequest, rerunRequest)` by hand, with a sixth call in `startManualDream` for the post-start overlap. Nothing forced a new branch to remember the restore, and a missed one silently drops a queued request.

## Decision

- Add `src/dream-claim.ts` exporting `claimPendingTriggers(stores, projectKey, claims)`. It takes the planned requests and returns a `TriggerClaim` with `manualRequest`, `rerunRequest`, an `incomplete` flag for a take that lost the race, and one idempotent `restore()` that puts back whatever was taken.
- `TriggerClaimStores` narrows each queue to `Pick<DreamManualRequestStore, "take" | "restore">` and `Pick<DreamRerunRequestStore, "take" | "restore">`, so the scope cannot touch anything else.
- `runPendingTriggers` builds one claim, folds the three pre-start checks (incomplete claim, shutdown/lease, runtime busy) into a single `startable` gate, starts the run only when the gate passes, and restores through one call when it does not. The post-start overlap and lost-lease branches merge into one restore call that keeps the overlap retry.
- `startManualDream` claims only the manual queue through the same scope and restores through `claim?.restore()`.
- Observable behaviour is unchanged: the same stores receive the same take and restore calls, the same overlap-with-lock retry is scheduled, and the same notifications fire.

## Rejected options

- **Let the planner return the undo closure**: `planPendingTrigger` is a pure policy function tested without stores (ADR-0100); giving it store handles would turn policy into I/O.
- **Keep the per-branch `restoreTriggerClaims` calls**: every new failure branch must remember the restore, and the six call sites are the evidence that remembering is the failure mode.
- **Wrap the start path in `try/finally`**: the run continues in the background, so the "who owns the claims" decision outlives the function frame; an explicit idempotent `restore()` reads better than a `finally` whose condition is set later in a promise callback.
- **Fold both request queues into one store**: ADR-0127 already shares the claim/restore implementation through `DreamTriggerRequestStore`; the two subclasses keep their own payload rules, and this change only shares the undo protocol.

## Consequences

- Claim/undo has one implementation and direct unit coverage in `test/unit/dream-claim.test.ts` (takes, skipped queues, incomplete claim, failed take, failed restore, empty claim).
- `runPendingTriggers` has two restore call sites instead of five; `startManualDream` keeps one, through the same handle.
- A future trigger kind joins `TriggerClaimStores` and gets the same restore ordering (manual first, then rerun) without another copy of the protocol.
