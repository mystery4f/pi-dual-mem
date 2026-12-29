# ADR-0120 — Nightly missed-slot catch-up and dream-nightly command

## Background

The nightly dream timer advances one deterministic slot at a time. When a session was not running at the scheduled 03:00 time, the next local tick previously recorded `missed` and moved `nextRunAt` to the following day. That kept the schedule predictable but silently dropped missed nightly curation whenever the machine was asleep or no session was open. The same release removes the old manual `/dual-mem dream-run` command in favor of an explicit nightly command, so the distinction between light session-end runs and heavy nightly runs is visible in the command surface. This supersedes the `/dual-mem dream-run` command-surface part of ADR-0119 (`docs/adr/0119-light-session-end-dream-mode.md`); its light session-end behavior stays in force. It also supersedes ADR-0029's missed-slot behavior (`docs/adr/0029-nightly-dream-trigger.md`), which recorded a missed slot as skipped and never caught up, and ADR-0029's statement that nightly scheduling leaves the manual `/dual-mem dream-run` command unchanged; the rest of ADR-0029 stays in force.

## Decision

### Command surface

- `/dual-mem dream-nightly [focus...]` starts a heavy nightly dream run with full instructions, all dream tools, the 32-turn cap and all deterministic findings.
- `/dual-mem dream-run` is removed completely, including routing, grammar, autocomplete, options, usage text and stale-command checks. There is no alias.

### Missed-slot catch-up

- A nightly slot missed by more than `DREAM_NIGHTLY_MISSED_GRACE_MS` (5 minutes) is recorded as a `missed` skip record and as a persisted `missedCatchUp` marker on the nightly schedule state. `nextRunAt` stays at the missed slot while the marker is pending instead of silently skipping ahead.
- The next scheduling tick (including the tick at session start) sees the missed slot or the pending marker and attempts the missed catch-up once; a live session that observes the slot late persists the marker and enqueues the catch-up in the same tick. The marker is persisted before enqueueing so a crash between recording and enqueueing does not lose the catch-up.
- Catch-up still passes through the normal budget, empty and unchanged-freshness gates. If a gate skips the run, the marker is cleared, the skip record is kept and `nextRunAt` advances to the next nightly slot. Lock overlap is not a planner gate: the coordinator dispatcher restores the pending rerun request and retries through `scheduleOverlapRetry`, keeping the marker pending until the run resolves (the planner's `busy` branch remains for direct planner callers, not the production `runTick`).
- A successful or failed nightly outcome clears the marker; the next tick skips ahead deterministically. Repeated ticks while the marker is pending do not enqueue duplicate runs.

## Rejected options

- **Advance `nextRunAt` and leave the missed slot skipped**: this is the old behavior that loses nightly curation whenever no session was running.
- **Catch up without persisting a marker**: a crash or restart between the missed tick and the enqueue would lose the catch-up, and multiple ticks could enqueue the same missed slot.
- **Bypass budget or overlap checks for catch-up**: catch-up must obey the same cost and concurrency limits as an ordinary nightly run; bypassing them would spend model calls or overlap another dream.
- **Keep `/dual-mem dream-run` as an alias**: the issue requires removing the old command so the nightly command is the single explicit heavy manual entry point.

## Consequences

- A missed nightly slot runs once on the next scheduling tick or session start if the project is idle and within budget, stays pending across lock overlap, and remains observable through the schedule state's skip records.
- Users see the heavy manual command under `/dual-mem dream-nightly`; old references to `/dual-mem dream-run` are documented as removed.
- Tests in `test/unit/dream-nightly.test.ts` and `test/integration/dream-trigger-coalescing.test.ts` cover the marker lifecycle, gate clearing, single enqueue and session-start catch-up; command tests cover the renamed handler and removal.
