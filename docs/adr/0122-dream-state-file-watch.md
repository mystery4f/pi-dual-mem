# ADR-0122 — Watch the shared dream state file instead of polling

## Background

ADR-0069 replaced the fixed 1-second poll of `dreams/state/<encodedProjectKey>.json`
with a chained `setTimeout` backoff capped at `IDLE_POLL_CAP_MS = 60_000`. Its own
consequences record the cost: an idle session polls once a minute, so a dream that
starts in another session can stay invisible for up to 60 seconds, and a short run
finishes between two ticks and is never shown as running — the idle session only
sees the `last` record afterwards.

Sitting in a second session while another session runs a dream therefore shows an
idle widget, which reads as a broken shared state. The options considered in
ADR-0069 were re-evaluated:

- Lowering the idle cap to 10 seconds was rejected: every idle session would read
  the state file six times a minute again, undoing ADR-0069's 98% idle read
  reduction. Polling is the wrong mechanism for "something changed".
- The `fs.watch` option ADR-0069 rejected is now accepted: the state directory is
  a single small directory under the data dir, the writes are already atomic
  renames, and the watcher needs no cross-session RPC or daemon.

## Decision

- `SharedDreamState.startPoll` watches `<dataDir>/dreams/state/` with `fs.watch`
  (non-recursive) in addition to the existing backoff poll. `stopPoll` closes the
  watcher together with the timer, so the watcher shares the poll lifecycle and
  `pollMs <= 0` still means "no polling and no watcher".
- A change event whose filename is absent or equals `<encodedProjectKey>.json`
  schedules one coalesced refresh: the first event arms a fixed 50 ms window and
  re-reads the state file when the window closes; events arriving while a window
  is armed are covered by that read, so at most one reload runs per window and a
  stream of writes faster than the window cannot starve it. Events naming any
  other file are ignored.
- The watcher never replaces the poll. The existing backoff loop stays as the
  safety net (idle cap 60 s) for missed events, a re-created directory and
  platforms where the watcher is unreliable.
- If `fs.watch` throws at startup (ENOENT, unsupported filesystem) or emits an
  error, the watcher is closed and the session continues with the poll only —
  no behaviour change compared to today. The watch is re-attempted on the next
  `startPoll` (session start), not retried on a timer. The watcher creates the
  state directory when it is missing, so a first-run project arms it too.
- A watcher-driven refresh updates the shared dream state and repaints the panel;
  it does not call `refreshStatus`, so the expensive status line rebuild (entry
  reads for usage percentages, capture stats) still runs on the session's own
  events only. Pending and capture counts on an idle session keep the existing
  freshness.

## Rejected options

- **Lower the idle poll cap to 10 s**: reintroduces 6 reads per minute per idle
  session; scales with the number of open sessions.
- **Watch the file path instead of the directory**: an atomic rename replaces the
  file, so a file-level watch goes dead or needs re-arming on every write; a
  directory watch sees the rename as an event without re-arming.
- **Keep polling and only label the lag**: leaves the reported inconsistency in
  place.

## Consequences

- An idle session learns about another session's dream start within one debounce
  window (about 50 ms) instead of up to 60 s, with zero idle reads while nothing
  changes.
- During a run the watcher fires on each state write; one reload per 50 ms window
  bounds the reads, and the existing active-state 1 s poll cadence remains as the
  floor.
- One new platform surface (watcher lifecycle). Every failure path degrades to the
  ADR-0069 poll, which stays tested.
- ADR-0069's rejected-option entry for `fs.watch` is superseded by this ADR; the
  backoff schedule and `pollNow` contract stand unchanged.

## Acceptance

- Unit tests in `test/unit/shared-state-poll.test.ts` (or a new sibling):
  watcher event triggers a load and `onPanelChange`; bursts coalesce to one read;
  events for other filenames are ignored; watcher error or startup failure falls
  back to polling; `stopPoll` closes the watcher; `pollMs <= 0` creates neither.
- Integration test with two sessions: a state write made by the leader becomes
  visible in a non-leader session within the debounce window while its poll is at
  the 60 s idle cap.
- `npm run verify` and `npm run check:english` stay green.
