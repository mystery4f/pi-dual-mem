# ADR-0104 — Durable apply intent for provisional dream writes

## Background

`executeProvisionalCandidate` applied the memory change first and called `reviewStore.recordDecision` afterwards. When the memory write succeeded but recording the decision failed, the item stayed pending; confirming it again applied the same change a second time and wrote a duplicate history entry in the change log.

## Decision

- Add `src/apply-intent.ts` with a per-candidate intent record under `reviews/<projectKey>/intents/<id>.json` (atomic write) carrying `schema: 1`, `id`, `projectKey`, `state` (`applying | applied | failed`) and `at`.
- Before applying, write the `applying` intent; if reading an existing `applying` intent, check the target store first: a landed upsert (matching name, content, category and description) or delete (name absent) marks the intent `applied` and skips the apply.
- An existing `applied` intent skips applying again and proceeds directly to recording the confirmation.
- If the intent cannot be recorded, refuse to apply and return an error, so no change lands without a durable trace.
- If the apply returns an error, clear the intent (fall back to marking it `failed`); after a successful apply, mark the intent `applied` before recording the decision. A failed decision record leaves the intent in place so a retry sees `applied` and only records the decision.
- Once the decision is recorded, clear the intent.

## Rejected options

- **Record the decision before applying**: a failure between the two would leave a confirmation for a change that never happened, and the pending item would be unresolvable.
- **Retry blindly on the next confirmation**: the old behaviour; a failed decision record causes a second memory write and duplicate change-log rows.
- **Make `recordDecision` and the store write one transaction**: the memory stores and the review store are separate files with separate locks; a crash-safe intent record is the smaller seam.
- **Mark approved items "applied, pending reconciliation" in the review item**: that changes the review item state machine and requires reconciliation elsewhere; the intent file keeps the recovery local to the apply path.

## Consequences

- A retry after a failed decision record verifies the landed change and only records the decision, so the memory store is written once.
- A stale intent for a resolved candidate is harmless and cleared on the next decision.
- Tests cover a failed-first-then-successful decision record producing one change-log row and one applied item, and a retry not applying twice.
- `npm run verify` covers the change through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
