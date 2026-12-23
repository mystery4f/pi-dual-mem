# Handoff — pi-dual-mem phase 4: idle cost

Written: 2026-12-23 (+0800)
Branch: `refactor/phase4-idle-cost` (from `origin/main` 67eb630)

## Completed

- Step 4.1 (`da9dfd0`): measured reads before any change and recorded them in `docs/adr/0069-shared-state-poll-backoff.md`.
  - Idle: 60 `readFile` per minute per open session at `pollMs = 1000` (one `dreams/state/<key>.json` read per tick); 0 `readdir`, 0 `writeFile`.
  - Ordinary round (cached snapshot, 5 global entries, 1 capture record, no pending): 7 `readFile` + 9 `readdir` + 0 `writeFile`.
  - Capture round (first turn, snapshot capture): 14 `readFile` + 13 `readdir` + 2 `writeFile`.
- Step 4.2 (`9d8aef5`): the poll in `src/shared-dream-state.ts` uses chained `setTimeout` with backoff — 1 s (`pollMs`) while `hasActiveDream()` is true (cached project state for the coordinator's project key with `projectStateProgress(...)?.outcome === "running"`) or the coordinator/leader identity changed on the tick; otherwise doubled up to `IDLE_POLL_CAP_MS = 60_000`. Added `pollNow(ctx)` to `SharedDreamState`; `src/index.ts` calls it after leadership is decided in `session_start` and in the `agent_settled` handler. `startPoll`/`stopPoll` signatures unchanged; `pollMs <= 0` still disables polling; `unref` kept. New `test/unit/shared-state-poll.test.ts` (6 tests with fake timers).
- Step 4.3: skipped. 4.1 shows a per-round cost, but the plan's mechanism (let `buildStatus` reuse the round's snapshot) cannot remove it: an ordinary round has no freshly built snapshot (`SnapshotService.ensure` returns the cached one), and the snapshot holds budgeted text, not per-library index usage; the only duplicate (5 entry reads on a capture round) would freeze the status percentages if reused. Rationale and numbers are in ADR-0069. Reducing the ordinary-round cost needs the cached store layer with invalidation from the backlog (items C1/C2).

## Not done / notes

- `docs/plan-refactor-phases.md` was not edited; phase 3 did not edit it either, so Phase 4 is not marked there.
- Pending requests live in a separate store and are not part of `DreamProjectState`, so the active predicate covers only a fresh `active` record. A request filed by another session while this one is idle shows on the next tick (up to 60 s) unless `agent_settled` or a leadership change fires first.
- A mid-session leadership change is detected in the poll loop: the next scheduled tick resets the delay to `pollMs` and polls; no immediate hook exists in `dream-triggers.ts` for a takeover.
- `README.md` and `README.zh-CN.md` ADR range updated to ADR-0069; ADR-0068 untouched.

## Verification evidence

- `npm run verify`: exit 0 — 110 files, 1094 passed, 1 skipped; lint, typecheck, english, docs and commands checks passed.
- `npm run check:english`: exit 0.
- `git --no-pager status -sb`: only intended files changed.

## Next step

- Phase 5 of `docs/plan-refactor-phases.md` is "never on its own": it does not start without the user's say-so.
