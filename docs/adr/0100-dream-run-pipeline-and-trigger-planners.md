# ADR-0100 — Dream run pipeline and trigger planners

## Background

After ADR-0077 and ADR-0081 the dream runtime lived in `src/dream-run.ts` as one long script, and trigger decisions were spread across timers, coordinator heartbeat checks and event handlers in `src/dream-triggers.ts` and `src/dream-session-end.ts`. A trigger that needed to know whether a run should start had to emulate timers, locks and settle events, so debounce, cooldown, manual override and rerun rules could only be verified through integration tests. The handoff builder in `src/dream-journal.ts` truncated or dropped fields in an ad-hoc order, and a scheduled-run previous error entered the prompt without a size bound. A late completion could also clear an active marker that a newer run had already claimed.

## Decision

- Split `runDream` into four phases inside `src/dream-run.ts`: `prepareRun` (lock, scan, input assembly), `executeRun(session)` (exported executor and admission call), `finalizeRun` (checkpoint, archive, report, journal, notices) and `failRun` (failure report, journal and lock release). Phases share one session object instead of closure state so each can be tested directly.
- Add `src/dream-dispatch.ts` with the pure planner `planPendingTrigger(input)` returning `action: none | run`, reasons (`manual`, `session-end`, `nightly`), claims (`manual`, `rerun`), eligibility flags, optional `retryAfter`, `discardRerun` and `previousError`. Trigger state is an explicit `idle | dispatching | shutting-down` machine; timers only apply the planned action.
- Add the pure `planSessionEndTick(input)` planner in `src/dream-session-end.ts` returning `skip`, `none`, `wait { delayMs }` or `enqueue { activityKey }`, with the debounce (30 s), minimum interval (10 minutes) and poll (100 ms) constants. The scheduler keeps only the timer and state write.
- Merge leader startup into `activateLeadership(ctx, projectKey)` in `src/dream-triggers.ts`; the shared config is read through a per-activation cache (`configCache ??= deps.ensureConfig()`) reset when leadership ends.
- `DreamProjectStateStore.finish` and the coordinator finish path clear an active marker only when the supplied run id matches the current run id (or no id is supplied), so a finishing run never clears a newer run.
- Bound the scheduled-run `previousError` written into the prompt to `DREAM_PREVIOUS_ERROR_MAX_CHARS` (2,000 characters) with a truncation marker.
- Replace the ordered truncation branches in `buildDreamHandoff` with a declarative degradation ladder: sections (extras, checkpoint report excerpt, success/error, request, run detail) are dropped in listed order, and the run block falls back from full to minimal to absent, until the handoff fits its budget.

## Rejected options

- **Keep trigger decisions inside timers and handlers**: tests would still need fake clocks and event sequences to reach a debounce or cooldown branch, and the idle/dispatching/shutting-down transitions would stay implicit.
- **Make `executeRun` reachable only through `runDream`**: the executor needs direct unit coverage for admission, progress and cancellation without acquiring locks and scanning captures.
- **Compare a completion timestamp to decide whether to clear the active marker**: clock skew and equal timestamps make the comparison ambiguous; comparing the run id is exact.
- **Let the handoff sort fields by size at runtime**: a fixed ladder is predictable and testable, and the order matches the reader's priority (run context first, extras last).

## Consequences

- Trigger flows are now covered by pure unit tests for `planPendingTrigger`, `planSessionEndTick`, handoff degradation and guarded finish; `runDream` tests stay as the end-to-end pin.
- `src/dream-triggers.ts` and `src/dream-session-end.ts` hold timers, leases and state writes only; a change to trigger policy belongs in the planners.
- A scheduled previous error can no longer grow the dream prompt without bound.
- `npm run verify` covers the restructure through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
