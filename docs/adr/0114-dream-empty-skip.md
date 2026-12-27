# ADR-0114 — Dream empty skip

## Background

ADR-0107 added a deterministic pre-flight guard that skips a dream run when the capture window and pending candidates are unchanged or the daily model-call cap is reached. Two paths still let a model call happen on an empty workspace: nightly scheduling treated "no entries and no captures" as an ordinary tick, and a manual run with no round request had no check for an empty entry library, window and candidate pool.

## Decision

- Nightly planning gains a skip reason `"empty"`: when `entryCount === 0` and `captureCount === 0`, `planNightlyTick` returns `{ action: "skip", reason: "empty" }` before the unchanged and retry branches, and records the skip in the nightly schedule state. `analyzeDreamInputs` now reports `captureCount` (normalized captures).
- `executeRun` checks the library entry count, the scan-window capture count and the candidate pool before calling the model: when all are zero and there is no non-empty round request, it calls `skipGuardRun` with reason `"empty"`, writing the same skipped report, journal entry and run record as the other guard skips (zero model calls).
- An explicit round request still proceeds, so an operator can force a run on an empty workspace.

## Rejected options

- **Reuse the existing `unchanged` / cursor skip reason**: an empty project has no previous successful window to compare against, so `unchanged` is misleading; `empty` says exactly why nothing ran.
- **Skip inside the guard only (`shouldCallModel`)**: the guard runs after input analysis; checking the empty library in `executeRun` keeps the nightly planner and the manual path on the same rule without a model turn.
- **Let the model answer "nothing to do"**: that is one model call for zero findings, which is the spend ADR-0107 exists to remove.

## Consequences

- Empty projects and empty capture windows record an explicit `empty` skip in nightly state, the journal and the run directory instead of spending a model call.
- A manual run with no request on an empty workspace returns `ok: true` with `modelCalls: 0`.
- Tests: `test/unit/dream-nightly.test.ts`, `test/unit/dream-guard.test.ts`, `test/unit/dream-triggers.test.ts`.
