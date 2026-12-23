# ADR-0069 — Shared-state poll backoff

## Background

The status widget learns about another session's dream through the poll in `src/shared-dream-state.ts`. Each tick calls `deps.projectStateStore.load(targetKey)`, which reads one file: `dreams/state/<encoded project key>.json` (`DreamProjectStateStore.load` in `src/dream-state.ts`). Until this change `startPoll` armed `setInterval(poll, pollMs)` with `pollMs` defaulting to 1,000 ms (`src/index.ts`: `dreamStatePollMs ?? 1_000`), so every open session read that file once a second forever, with or without a dream running.

### Step 4.1 measurement

How counted: reads per tick come from `DreamProjectStateStore.load` (`src/dream-state.ts`), one `readFile` of `dreams/state/<key>.json` and nothing else (no directory listing). Per-round counts were measured with a temporary test that wrapped `fs` reads/writes/readdirs around one full turn (`session_start` + `before_agent_start` + `refreshStatus`) against a store with 5 global entries, 1 capture record and no pending proposals; the test was deleted after the numbers were recorded.

| Scenario | readFile | readdir | writeFile |
| --- | --- | --- | --- |
| Idle, per tick (1 s) | 1 (dream state) | 0 | 0 |
| Idle, per minute at `pollMs = 1000` | 60 | 0 | 0 |
| Ordinary round (cached snapshot, 5 global entries) | 7 (1 dream state + 1 capture record + 5 global entry files) | 9 (3 provisional active, 1 captures records, 1 reviews pending, 1 bundles active, 3 library entry dirs) | 0 |
| First-turn round (snapshot capture) | 14 (provenance 1 + 5 global entries read twice + usage 1 + usage lock 1 + dream state 1) | 13 (3 provisional active, 2 captures records, 1 reviews pending, 1 bundles active, 6 library entry dirs) | 2 (usage.json + lock) |

- Idle: N = 60 reads a minute per open session at `pollMs = 1000`. A leadership change adds one `settleStale` read and write (leader only, when a stale active is present).
- One ordinary round = 7 `readFile` + 9 `readdir`; a capture round = 14 `readFile` + 13 `readdir`. The 5 global entries are read twice on a capture round (`collectSections` in `src/injection-budget.ts` and `buildStatus` in `src/status.ts`) and once on an ordinary round (`buildStatus` only).

### Step 4.3 decision: skipped

The plan's step 4.3 ("let `buildStatus` reuse the snapshot the round already built") was checked against these numbers and skipped:

- An ordinary round has no freshly built snapshot: `SnapshotService.ensure` (`src/snapshot.ts`) returns the cached snapshot while the session is unchanged, and it is only rebuilt on the first turn, compact or session tree switch. `buildStatus` reads each library store's index usage; the snapshot holds budgeted text, not that usage.
- A capture round has the only duplicate (the entry files read by `collectSections` and `buildStatus`, 5 extra reads), and reusing a frozen usage snapshot would freeze the status percentages after writes and external changes. Removing the ordinary-round cost needs the cached store layer with invalidation from the backlog (items C1/C2), not a snapshot hand-off.

## Decision

- The poll in `src/shared-dream-state.ts` uses chained `setTimeout` (`unref` kept) instead of `setInterval`. The first delay is `pollMs`. After each tick the delay is:
  - `pollMs` (1 s) when a dream is active for the project or the coordinator/leader identity changed on that tick;
  - otherwise doubled, capped at `IDLE_POLL_CAP_MS = 60_000` (a constant, not a setting).
- Active predicate (`hasActiveDream`): the cached project state exists for the coordinator's project key and `projectStateProgress(cache, { now, ttlMs })?.outcome === "running"` — an `active` record whose heartbeat is inside the TTL (`DREAM_PROJECT_STATE_TTL_MS`, 60 s). A stale active becomes `interrupted` and counts as idle, so an abandoned run does not hold every session at 1 s. Pending requests are not part of `DreamProjectState` (they live in the separate request store), so "request pending" is not in the predicate; the `agent_settled` and leadership resets cover the moments a request can be filed or picked up.
- `SharedDreamState.pollNow(ctx)` cancels the pending timer, polls once, resets the backoff to `pollMs` and re-arms; it is a no-op when polling is not running (`pollMs <= 0` or before `startPoll`). `src/index.ts` calls it after leadership is decided in `session_start` and in the `agent_settled` handler.
- Leadership change inside the loop: each tick compares `deps.getCoordinator()` identity and `deps.isLeader()` with the previous tick. No hook exists in `dream-triggers.ts` for a mid-session takeover, so a change is noticed on the next scheduled tick; that tick resets the delay to `pollMs` and polls immediately.
- `startPoll`/`stopPoll` signatures are unchanged; `pollMs <= 0` still means no polling.

## Rejected options

- **Fixed 1 s interval, status quo**: 60 file reads a minute per open session, 86,400 a day, even with no dream running; with several pi sessions open the shared state file is read several times a second around the clock. Backoff keeps the 1 s cadence only while a dream is actually active.
- **Keep 1 s while any `active` record exists (ignore TTL)**: a crashed run leaves `active` behind; the heartbeat TTL already turns it into `interrupted`, and polling fast on a dead run would keep the cost forever.
- **File watcher (`fs.watch`)**: reacts faster but adds platform-specific watcher lifecycle, races on atomic rename and a new failure surface; out of scope (ADR-0036 non-goal).
- **Make the cap or schedule configurable**: no user asked for it; a constant is enough and a setting would need schema, docs and tests.

## Consequences

- Idle session: ticks at 1 s, 3 s, 7 s, 15 s, 31 s, 63 s, 123 s, 183 s, ... and then one read a minute (about 1 read/min instead of 60, roughly 98% fewer idle reads).
- Active dream: still one read per second, so another session's progress shows within one 1 s interval.
- `agent_settled` and the session-start leadership decision poll immediately; a mid-session leadership change is picked up on the next scheduled tick (up to 60 s later while idle) and resets the cadence.
- A pending request filed in another session while idle becomes visible on the next tick (up to 60 s) unless an `agent_settled` fires first.
- No new setting, env var, command or tool; no change to the dream runtime/coordinator, triggers, write path, pending panel or status widget layout.

## Acceptance

- `test/unit/shared-state-poll.test.ts` covers: the idle backoff reaches the cap and makes no `load` call for a full 60 s window after it; an active dream keeps the 1 s cadence and shows within one interval; a stale active heartbeat counts as idle; `pollNow` polls immediately and resets the backoff; a coordinator/leader change resets the backoff; `pollMs <= 0` never polls.
- `npm run verify` and `npm run check:english` are green.
