# ADR-0127 — One trigger request store

## Background

Two stores implement the same project-level queue-request lifecycle: `DreamManualRequestStore` (`src/dream-state.ts`) for manual dream requests and `DreamRerunRequestStore` (`src/dream-activity.ts`) for coalesced nightly and session-end triggers. Both write one JSON sidecar per project, merge a later request into the queued one, claim it with an atomic rename, and put it back on disk when the run does not start. The payload differs (`domains` / `request` / `previousError` vs `reasons` / `scheduledFor`), and so do a few details: the manual store creates only once with `link()`, the rerun store always merges, and only the rerun store takes the sidecar lock when claiming. Following one trigger request means reading four files.

## Decision

- One generic `DreamTriggerRequestStore<Request>` owns the shared shell: `configure`, `pathFor`, `load`, `take` and `restore`. The per-kind differences live in an adapter `{ parse, merge, pathFor }`.
- `take` always claims under the sidecar lock (`withFileLock` on `${path}.lock`), matching the rerun store; the manual store's unlocked rename is gone.
- The two named stores stay as thin shells over the generic store, so callers and dependency types do not change. Each keeps its own `enqueue` because the semantics differ: a manual request is created once and returns whether it queued, while a rerun request always merges so nightly and session-end reasons coalesce.
- Merge rules stay per kind and sit in the adapter: a manual request keeps the newer `requestedAt`'s fields with a domains union; a rerun request keeps the first request identity on enqueue and the earlier `requestedAt` on restore.
- `DreamManualRequestStore.mergeOrEnqueue` (no callers) and the `claim` alias (callers call `take`) are removed.
- Disk paths do not change: `dreams/requests/<encoded>.json` and `dreams/rerun/<encoded>.json`. No migration.

## Rejected options

- **Extract only the claim dance into a shared helper**: `load`, `restore`, `pathFor` and `configure` stay duplicated, and the lifecycle still spans two classes.
- **Delete the named stores and construct the generic store directly at each call site**: touches six call sites and their dependency types with no behavioural gain.
- **Unify the two `enqueue` semantics**: the manual queue answers "already queued" to the user and must not overwrite the queued request, while rerun triggers must union reasons; one rule would break either the notification or the coalescing.

## Consequences

- A third trigger kind needs only a payload type, a parse, a merge and a path.
- Claim and merge can no longer interleave for manual requests: `take` now holds the same lock `updateSidecar` holds.
