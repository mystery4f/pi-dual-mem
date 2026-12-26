# ADR-0103 — In-place refresh for changed dream proposals

## Background

`admitDreamProposals` deduplicated proposals by `candidateSignature(action, scope, domain, name)` alone. Once a pending dream candidate existed for a target, any later proposal for the same target — even with a different description, content or reason — was counted as a duplicate and dropped, so a dream run could never update an existing pending proposal to newer content. `saveCandidate` already overwrote a pending item in place, but admission never reached it.

## Decision

- Compare full candidate content (`action`, `scope`, `domain`, normalized name, `category`, `description`, `content`, `reason`) with `sameCandidateContent`; identical content for the same signature is still counted as a duplicate and not written.
- When content differs for a signature that already has a pending candidate, whether earlier in the same response or already in the pending pool, reuse its id as `refreshId`, save the new content through `reviewStore.saveCandidate` (which keeps the existing id and `createdAt`), and replace the queued pending-write metadata in place through `PendingWrites.replace`.
- Add a `refreshed` counter to the admission outcome and a note naming the refreshed candidate; a refreshed proposal does not increment `queued` or `duplicates`.
- Refused and recently rejected targets keep their existing collision refusals; quarantined and unsafe content is still refused before any save.

## Rejected options

- **Put the content digest into the candidate signature**: the id would change on every edit, leaving the old pending item behind and producing two pending items for one target.
- **Keep first-write-wins deduplication**: a stale proposal would block a newer, more accurate one indefinitely until the user decides it.
- **Delete the old pending item and enqueue a new one**: the user's pending view would lose the item's original position and created time on every refresh.

## Consequences

- One pending candidate per target, updated in place with its original id and creation time.
- Identical re-proposals remain deduplicated, and refused/rejected collisions keep their refusal semantics.
- Tests cover same-target content change refreshing in place (`duplicates=0`, one pending item, id unchanged) and a repeat of the new content counting as a duplicate.
- `npm run verify` covers the change through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
