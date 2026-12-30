# ADR-0125 — Gate session-end dream enqueue on a deterministic memory signal

## Background

Session-end triggers enqueue a light dream run after a conversation settles
(ADR-0119 — Light session-end dream mode and mode pipeline). That spends a model
call and writes a report even when the unread captures carry nothing worth
curating, such as a question about a failing build with no preference or rule.
ADR-0124 — Capture retention and per-mode read cursor — keeps captures active
and gives each dream mode a read cursor, so the captures a light run has not
processed are identifiable without consuming them.

Issue #116 adds a deterministic gate before the session-end enqueue: scan the
unread captures and skip the model call when none carries a memory hint. The
gate must stay cheap and must not silently lose real memories when its scan
cannot prove there is no signal.

## Decision

- Before enqueueing a session-end run, `readSessionEndSignal` scans active
  captures after the light mode's checkpoint cursor within `capture.window`
  through `CaptureStore.scanSnapshot`, then runs the `curate.ts` sentence
  heuristic (`hasCurateHint`) over the `user` captures in that window.
- When no unread user capture matches the heuristic, the scheduler records a
  `no-signal` skip instead of enqueueing: it saves the session-end state
  (`lastActivityKey` advanced to the settled marker) first and then appends a
  run-stats record with outcome `skipped`, reason `no-signal`, `modelCalls: 0`,
  `consumed: 0` and mode `light`. No model call, no markdown report and no
  pending candidate are produced.
- Saving the state before writing the run-stats record keeps a failed state save
  from leaving a duplicate `no-signal` record on the next tick.
- The gate fails open to the previous enqueue behaviour in three cases:
  `snapshot.outsideWindow > 0` (unread records exist beyond the scanned window,
  so a newer hint record was not inspected), `curate.heuristics` is off (the
  same flag `runHeuristicCuration` checks must not be enforced by the gate), or
  the capture store cannot be read and the signal probe returns undefined.
- A matching hint enqueues the light session-end run as before.

## Rejected options

- **Inspect only the oldest window and skip when it has no hint**: a no-hint
  backlog larger than `capture.window` would hide newer hint captures and starve
  session-end runs until the backlog drains.
- **Keep gating even when `curate.heuristics` is disabled**: the user turned the
  heuristic off; applying it in the trigger gate would contradict that setting.
- **Write the run-stats record before saving session-end state**: a state-save
  failure would leave the marker unconsumed, so the next tick would report the
  same skip again.
- **Ask the model whether the captures hold a memory signal**: that spends the
  very model call the gate exists to avoid.
- **Scan the whole unread backlog in the gate**: unbounded work on a large
  backlog; failing open on overflow keeps the gate cheap and preserves the old
  behaviour.

## Consequences

- Conversations with no deterministic memory hint cost zero model calls and
  produce no report; the skip remains visible as a `no-signal` run-stats record.
- Overflowing the scope window, disabling heuristic curation or an unreadable
  capture store all fall back to enqueueing, so a hint can still cause an
  unnecessary run but is never silently dropped.
- Tests cover the cursor cut, the window-overflow fail-open, the disabled
  heuristics fail-open and the no-signal run-stats record.
