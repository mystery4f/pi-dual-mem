# ADR-0116 — Dream reset acquires the dream lock

## Background

`/dual-mem dream-reset` refused whenever the project coordinator leader lease was not held by the requesting session: it ensured and started a coordinator, then checked `holdsLease` alongside the fresh project-state heartbeat. ADR-0036 makes the coordinator lease the scheduler ownership marker, not an in-flight run marker, so an idle session that held the lease kept reset refused until its lease expired or was released. In practice an idle editor session held `dreams/coordinator/<encodedProjectKey>.json` with a refreshed heartbeat indefinitely, blocking reset from a terminal session in the same repository even when no dream run existed.

The only real cross-process in-flight exclusion is the per-project dream lock (`captures/<encodedProjectKey>/dream.lock`), acquired by every dream run (`CaptureStore.acquireDreamLock`) and released when the run ends. A run is in flight exactly while that lock is held.

## Decision

- `dreamReset` acquires the per-project dream lock with the requesting session id after the existing running-runtime and disabled-model checks and after `beginReset`. The lock is a minimal structural dependency (`acquireDreamLock(projectKey, sessionId)`) wired to `CaptureStore.acquireDreamLock`; the module does not import store internals.
- When the lock is contended, reset notifies `A dream run is active for this project; wait for it to finish before /dual-mem dream-reset.`; any other lock failure shows `lock.message` with the `[pi-dual-mem]` prefix. Both return without opening the runtime.
- The lock is held across the remaining checks (fresh project-state heartbeat, running-runtime re-check, queued-trigger check) and the runtime open/reset/close sequence, and released in a `finally` on every path: success, refusals, unsupported runtime and runtime errors.
- The fresh `state.active` heartbeat check remains as a secondary guard through `activeDreamSession` (which ignores an empty `sessionId`), with its existing refusal message; the `runtime.isRunning()` and pending-trigger refusals stay unchanged.
- The coordinator gate and `ensureCoordinator` dependency are removed from the dream control module and its wiring. The coordinator lease still guards scheduling and run ownership under ADR-0036.
- The runtime open path used by reset no longer requires coordinator leadership; scheduled runs keep their leader checks when they open the runtime.
- This supersedes the reset leader-gate detail of ADR-0078 and the ADR-0060 rule that refused reset while another session held the coordinator lease (reset no longer checks or starts the coordinator lease).

## Rejected options

- **Keep the coordinator lease gate for reset**: the lease is held by an idle session for as long as that session is alive, so reset stays refused with no dream run in flight; the lock already expresses the condition reset actually needs.
- **Add a `--force` flag to bypass the lease**: the refusal is wrong for every normal reset, and a force path adds a second contract while leaving the default broken.
- **Delete or steal the lease file manually**: deleting another live session's lease breaks scheduling ownership and races with its heartbeat; the lease is not the coordination that reset needs.

## Consequences

- Reset succeeds while another live session holds the coordinator lease as long as no dream run holds the per-project dream lock.
- Reset still refuses while a dream run is actually in flight, because the run holds the same lock.
- `DreamControlDeps` drops `gate` and gains `acquireDreamLock`; `DreamControlTriggers` drops `ensureCoordinator`, and `beginReset`, `endReset` and `hasPendingTrigger` are required and wired from the trigger module so production tracks reset projects and refuses queued triggers.
- Tests: `test/unit/dream-control.test.ts`, `test/integration/dream.test.ts`.
