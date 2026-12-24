English | [简体中文](plan-refactor-phases.zh-CN.md)

# Plan: phased refactor of pi-dual-mem

Status: proposal written 2026-12-23 at the user's request. Phases 1 to 4 were approved and landed the same day; phase 5's `src/dream.ts` split landed in ADR-0077 and its `src/commands/memory.ts` split landed in ADR-0087, and the remaining splits are not scheduled. A phase starts only on the user's go, and its first step is to re-check every cited line against that day's source.

Baseline: `main` at `13fec1c`. Sizes are `wc -l` on that commit: `src/` holds 66 modules and 38,852 lines; `test/` holds 112 files and 38,778 lines.

## Related documents

- `docs/idea-backlog.md` (triaged 2026-12-20) already lists most of the cost findings. This plan cites its groups and item numbers (group `A` data safety, group `C` maintenance) instead of restating them, and adds what the backlog lacks: the exact sites, an order, and a proof for each step.
- `docs/persistence-architecture.md` maps every file the plugin writes and already states the non-atomic entry write.
- `docs/adr/` holds the decided contracts. A phase that changes one opens with an ADR that names the rejected options.

## Findings

| # | Finding | Evidence | Class | Phase |
| --- | --- | --- | --- | --- |
| 1 | The pre-commit gate cannot pass on this Windows machine, so every commit here bypasses it | `.githooks/pre-commit` runs `npm run verify` on the staged tree. Measured 2026-12-23 before any change: 4 tests fail in `test/unit/capture-clean.test.ts` with `EPERM: operation not permitted, symlink`; 1051 pass and 5 are skipped. The permission test at `test/unit/capture-clean.test.ts:393` already skips with `it.skipIf(process.platform === "win32" \|\| process.getuid?.() === 0)`; the four symlink tests do not | gap | 1 |
| 2 | No gate checks ADR numbers or bilingual document pairs | Two files are ADR 0049: `docs/adr/0049-guidance-trim-and-recall-card.md` (`de92e51`, 14:08) and `docs/adr/0049-pi-style-dream-view-transcript.md` (`3d3d186`, 14:37 the same day). `scripts/check-acceptance-links.mjs` reads only the highest scope document and the ADRs, and only for test paths. `scripts/check-english.mjs` covers `src`, `skills` and `scripts` | gap; backlog C item 8, narrowed because `test/unit/config-schema.test.ts` already ties the schema to the parser | 1 |
| 3 | Four places overwrite entry files in place; a crash mid-write leaves a truncated file | `src/entry-store.ts:283` (upsert), `src/domain-store.ts:229` (legacy conversion), `src/bundle-transaction.ts:749` and `src/bundle-transaction.ts:761` (`restoreSnapshots`, the rollback of a proposal bundle) | gap; backlog A item 1 | 2 |
| 4 | Writing through a temporary file is hand-rolled at 17 sites with two different rename calls | Plain `rename`: `src/bundle-store.ts:648-649`, `src/capture-store.ts:526-527`, `src/config-writer.ts:480-481`, `src/dream.ts:2331-2333`, `src/provisional-store.ts:277-278`, `src/provenance.ts:171-172`, `src/quarantine.ts:192-193`, `src/review-store.ts:816-817`, `src/usage.ts:134-135`. `renameWithRetry`: `src/dream-activity.ts:100`, `src/dream-coordinator.ts:167`, `src/dream-coordinator.ts:235`, `src/dream-coordinator.ts:288`, `src/dream-nightly.ts:404`, `src/dream-session-end.ts:103`, `src/dream-state.ts:365`, `src/dream-state.ts:472` | gap | 2 |
| 5 | Four lock mechanisms; the two generic ones expire a lock by age alone and never refresh it | `withLock()` in `src/store.ts` creates a lock file (`LOCK_WAIT_MS = 2_000`, `LOCK_STALE_MS = 10_000`) and is called from `src/entry-store.ts`, `src/review-store.ts:563`, `src/provenance.ts`, `src/usage.ts`, `src/changes.ts`, `src/bundle-store.ts`, `src/bundle-transaction.ts` and `src/config-writer.ts`. `withFileLock()` in `src/file-lock.ts` creates a lock directory (2 s timeout, 5 s stale) and is called from `src/dream-activity.ts`, `src/dream-coordinator.ts`, `src/dream-nightly.ts`, `src/dream-session-end.ts` and `src/work-mode-feedback.ts`. Two more exclusive-create locks live in `src/capture-store.ts:1155` and `src/capture-store.ts:1236` (the dream lock refreshes every 30 s and is stale after `CAPTURE_LOCK_STALE_MS = 600_000`). `src/provisional-store.ts:158` keeps its own lock with `flag: "wx"`. In the two generic locks a waiter removes any lock older than the stale window, and the first holder's `finally` then removes the waiter's lock | gap; ADR-0009 set the 2 s and 10 s rule for one file; backlog C item 6 | 2 |
| 6 | The extension entry is one closure of 1,946 lines | `piDualMemExtension` spans `src/index.ts:188-2133`: 12 `pi.on` handlers between `src/index.ts:1442` and `src/index.ts:1775`, 8 `pi.registerTool` calls at `src/index.ts:1807-1843`, a 1 s timer at `src/index.ts:618`, the dream runtime, the three trigger entry points, and the manual dream starter from `src/index.ts:1844` to the end | maintenance cost; no ADR requires the shape | 3 |
| 7 | The leader test is copied ten times and ends two different ways | `coordinator` undefined or `!coordinator.isLeader()` at `src/index.ts:711`, `717`, `729`, `759`, `805`, `919`, `956`, `1202`, `1270` and `1303`; it throws at 805 and 919 and returns silently elsewhere | maintenance cost | 3 |
| 8 | An open session polls shared dream state every second, leader or not | `pollSharedDreamState` at `src/index.ts:596-609`; the timer at `src/index.ts:618` uses `dreamStatePollMs ?? 1_000` | backlog C item 4 | 4 |
| 9 | Every round rebuilds status from the libraries | `before_agent_start` (`src/index.ts:1598-1683`) calls `refreshStatus`, which calls `buildStatus` (`src/index.ts:580`, `src/index.ts:2167`). Backlog items C1 (capture counts) and C3 (embeddings) were not measured again here | backlog C items 1 to 3 | 4, after measuring |
| 10 | Six files are over 1,600 lines | `src/dream.ts` 2,553; `src/index.ts` 2,277; `src/dream-tools.ts` 2,104; `src/commands/memory.ts` 2,002; `src/ui/pending-panel.ts` 1,639; `src/ui/config-panel.ts` 1,621. The features they carry are decided (ADR-0026 to ADR-0063) | decided cost; only the split is open | 5; `src/dream.ts` split landed (ADR-0077), `src/commands/memory.ts` split landed (ADR-0087), the rest deferred |

## Decisions this plan keeps

- Dream proposals reach memory only through human review (ADR-0026, ADR-0027, ADR-0038, ADR-0040). The size of the review code is the price of that decision.
- The entry index is injected into the prompt. Only shared-domain entries are ever dropped, and the drop is stated: `src/injection-budget.ts:6`, `:112` and `:132` emit a count marker and a warning line, and profile, global and self entries are never dropped (ADR-0007, ADR-0011).
- Entry files have no backup copies; history is `changes.jsonl` and `/dual-mem undo` (ADR-0009, revision of 2026-12-18).
- Recall is opt-in and confirmed recall defaults to zero (ADR-0046, ADR-0054).
- Write policy defaults are `global: "auto"`, `domain: "auto"`, `profile: "confirm"` (`src/config.ts:990`, ADR-0010).

## Scope

In:

| Phase | Deliverable | Why it is in |
| --- | --- | --- |
| 1 | A pre-commit gate that passes on Windows; ADR-number and document-pair checks | A gate that is always red protects none of the phases after it |
| 2 | One atomic write helper and one lock primitive; no layout change | The only findings that can lose data |
| 3 | Entry point split into assembly, status, shared state and triggers; one leader gate | Pure refactor; makes phases 4 and 5 cheaper |
| 4 | Poll backoff, then measured fixes for per-round reads | Idle cost |
| 5 | The `src/dream.ts` split landed (ADR-0077) and the `src/commands/memory.ts` split landed (ADR-0087); remaining splits of `src/dream-tools.ts`, `src/ui/pending-panel.ts`, `src/ui/config-panel.ts` stay deferred | Only when another change opens that file |

Out, with the reason:

| Not in this plan | Reason |
| --- | --- |
| Changing write policies, the review flow or the injection model | Decided: ADR-0010, ADR-0027, ADR-0038, ADR-0046, ADR-0054 |
| A stored index or a database | ADR-0016: the index is derived from the entry files |
| Syncthing conflict copies and duplicate-name convergence | Backlog A item 2; needs its own design |
| New features from backlog groups B and D | Not a refactor |

Deferred, with the unlock condition:

| Deferred | Unlocked when |
| --- | --- |
| Splits of `src/dream-tools.ts`, `src/ui/pending-panel.ts`, `src/ui/config-panel.ts` (the `src/dream.ts` split landed in ADR-0077 and the `src/commands/memory.ts` split landed in ADR-0087) | A scheduled change has to edit that file anyway |
| Backlog C items 1 and 3 | The measurement in phase 4 shows the cost |
| Fixture dedupe (backlog C item 8 speaks of 928 cases) | A script reproduces the count |
| File watchers instead of polling | The backoff in phase 4 proves insufficient |

## Deletion test

| Module | If deleted | Verdict |
| --- | --- | --- |
| `withLock()` in `src/store.ts` | Locking moves into `src/entry-store.ts` and `src/review-store.ts` | Earns its name, but duplicates `src/file-lock.ts`; merge in phase 2 |
| `withFileLock()` and `renameWithRetry()` in `src/file-lock.ts` | The retry for Windows transient errors reappears in every dream store | Earns its name; becomes the one lock and write module |
| `MemoryFailure`, `MemoryUnavailableError`, `MemoryLockTimeoutError` in `src/store.ts` | Every store invents its own error shape | Keep as is |
| The leader test at the ten sites of finding 7 | Every session, not only the leader, would try to start a dream | Keep the check, extract one function in phase 3 |
| The 1 s timer at `src/index.ts:618` | The panel stops showing another session's dream | Keep the poll, add backoff in phase 4 |

## Phase 1 — A gate that can go green

Process correctness comes first: until this phase lands, no later phase has a working pre-commit hook on this machine.

| Step | Change | Proof it landed |
| --- | --- | --- |
| 1.1 | A symlink capability probe in `test/support/`; the four symlink tests in `test/unit/capture-clean.test.ts` skip with a stated reason when the probe fails, the way line 393 already skips the permission test | `npm run verify` exits 0 on this machine; the four tests report skipped |
| 1.2 | `scripts/check-acceptance-links.mjs` fails on a repeated ADR number; a case in `test/unit/acceptance-links.test.ts` | The case fails on a duplicate and passes on `main` |
| 1.3 | The same script fails when `docs/<name>.md` and `docs/<name>.zh-CN.md` differ in their count of `##` headings; the two README files are checked the same way; a case in the same test | Same |
| 1.4 | `docs/adr/0049-pi-style-dream-view-transcript.md` (the later commit) takes the next free number in its file name and title line; no other file cites either number today | `grep -rn "ADR-0049" docs src skills scripts` prints one file |

Acceptance:

| Behaviour | Proof |
| --- | --- |
| `npm run verify` passes on Windows without symlink privilege | The run on this machine |
| The symlink cases still run where the platform allows symlinks | The CI run for the commit |
| A repeated ADR number or an unbalanced document pair fails `npm run check:docs` | `test/unit/acceptance-links.test.ts` |

Phase 1 landed: `6bcce23` (symlink capability probe; the four symlink tests in `test/unit/capture-clean.test.ts` skip with a stated reason when the platform refuses symlinks), `b0fbd57` (ADR 0049 renumbered to 0064), `90046b7` (ADR-number and bilingual heading-pair checks in `npm run check:docs`).

## Phase 2 — One write path

Decision to record first, in a new ADR (the next free number, 0064 today, after step 1.4):

- Every overwrite goes through one helper, `atomicWrite(path, content)`: a temporary file in the target directory, then `renameWithRetry` onto the target. Append-only logs (`changes.jsonl`, `debug.log`, `feedback/work-mode.jsonl`) stay appends.
- One lock primitive for every critical section. The lock carries an owner token. A waiter takes over only a lock older than its stale window. A holder refreshes the lock while it works, or names a stale window longer than its worst case. `finally` removes the lock only when the token is its own.
- Lock paths stay as they are, so two plugin versions sharing one data directory still exclude each other. The ADR records which paths are files and which are directories.
- Rejected: a pid liveness check (not portable, and pids are reused); no stale takeover at all (a crashed holder would block every later write); an operating-system file lock (Node ships none, and `dependencies` would grow by one package).

| Step | Change | Proof it landed |
| --- | --- | --- |
| 2.1 | Add `atomicWrite` to `src/file-lock.ts`; switch the four in-place writes of finding 3 | `test/unit/entry-store.test.ts`, `test/unit/domain-store.test.ts`, `test/unit/bundle-transaction.test.ts` |
| 2.2 | Move the 17 hand-rolled sites of finding 4 onto `atomicWrite` | The stores' unit tests, unchanged and green |
| 2.3 | `withLock()` becomes a thin call with the same path, the same 2 s wait and the same `MemoryLockTimeoutError`; today only `test/unit/pending-bundles.test.ts` covers `E_LOCK_TIMEOUT`, so add one case per store family | `test/unit/file-lock.test.ts`, `test/unit/pending-bundles.test.ts` |
| 2.4 | Owner token, refresh and token-checked release in the one primitive | New cases in `test/unit/file-lock.test.ts` |
| 2.5 | Rewrite the "Read, write, and corruption behavior" section of `docs/persistence-architecture.md` and its Chinese pair | Wording only; no path changes |

Phase 2 landed: recorded in [ADR-0065](adr/0065-one-write-path-and-owner-token-lock.md).

Before:

```
upsert, delete, confirm, rollback, migrate
  |- EntryStore.upsert ---------- withLock (lock file) --- writeFile(target)              entry-store.ts:283
  |- rollback of a bundle ------- restoreSnapshots ------- writeFile(target)              bundle-transaction.ts:749, 761
  |- legacy conversion ---------- writeFile(target)                                    domain-store.ts:229
  |- review, usage, provenance .. temp file + rename             (9 sites, plain rename)
  |- dream state stores --------- withFileLock (lock dir) -- temp file + renameWithRetry  (8 sites)
```

After:

```
every overwrite ------------- atomicWrite(path, content) --- temp file + renameWithRetry
every critical section ------ withLock(path, work) --------- owner token, refresh, token-checked release
```

Acceptance:

| Behaviour | Proof |
| --- | --- |
| A replace that fails before or during the rename leaves the previous file complete and valid | `test/unit/file-lock.test.ts`, new case with an injected failing `rename` |
| A waiter does not enter while the first holder is inside a section longer than the stale window | `test/unit/file-lock.test.ts`, new case with a refreshing holder |
| A lock left by a crashed holder is taken after the stale window; a holder never removes a lock whose token is not its own | `test/unit/file-lock.test.ts`, two new cases |
| A timed-out write still reports `E_LOCK_TIMEOUT` with the ADR-0009 message | One new case per store family |
| A rolled-back proposal bundle leaves every restored file valid | `test/unit/bundle-transaction.test.ts` |
| No file name, directory or lock path changes | The diff of `docs/persistence-architecture.md` touches wording only |

Risk: steps 2.3 and 2.4 change how two sessions on one data directory meet. Land them in one release. Until then the gap stays as documented.

## Phase 3 — A smaller entry point

Pure refactor. Behaviour, registered names and `ExtensionOptions` do not change.

Rules:

- The factory only builds and registers. No action method (`pi.getSettings()`, `pi.appendEntry`, `pi.setActiveTools`, `ctx.ui.setStatus`) runs before `session_start`. The 2026-12-12 load failure came from one such call, and `test/integration/loader.test.ts` guards it.
- `ExtensionOptions` (13 readonly fields in `src/index.ts`) stays as it is; it is the seam every integration test uses through `test/support/fake-pi.ts`.
- Flat modules under `src/`, as the repository already does. No new directory.

Target shape; names are proposals and line ranges are approximate:

```
before: src/index.ts, 2,277 lines                 after
  one closure               188-2133
    wiring                  188-246
    capture, snapshot, status 247-595
    poll, write queue       596-762            src/shared-dream-state.ts  cache, settle, write queue, poll
    dream runtime           797-865            src/dream-runtime.ts       openDreamRuntime and the durable runtime
    triggers, coordinator   866-1441           src/dream-triggers.ts      requireLeader(), the three trigger entry points,
                                                                          the manual dream starter, session-end wiring
    12 hooks                1442-1800
    8 tools                 1807-1843           src/index.ts               build from options, register hooks and
                                                                          tools; about 300 lines
    manual dream            1844-2133
  pure helpers              2135-2277           src/status.ts              buildStatus and styling, moved unchanged
```

| Step | Change | Proof it landed |
| --- | --- | --- |
| 3.1 | Move the pure helpers (`configSnapshot`, `buildStatus`, `formatCaptureDetail`, `styleUsage`, `styleCount`, `stylePending`, `renderDomainBadges`, `DOMAIN_BADGE_COLORS`) out unchanged | `npm run check`; the integration suite, green |
| 3.2 | Extract the shared state (the cache, `settleLoadedSharedState`, `enqueueActiveState`, the write queue, the poll) into one object the factory creates | The integration suite, green; `test/support/fake-pi.ts` untouched |
| 3.3 | Extract the dream runtime and the triggers; replace the ten leader tests with one `requireLeader()` that throws the existing message | A new unit test: a lost lease yields one message from one place |
| 3.4 | The factory keeps construction and registration only | `test/integration/loader.test.ts`, unchanged and green |

Acceptance:

| Behaviour | Proof |
| --- | --- |
| The real pi loader loads the extension with no error | `test/integration/loader.test.ts`, unchanged |
| Every integration test passes with no edit to `test/support/fake-pi.ts` | `npm run test:integration` |
| The leader test exists once | `grep -c "isLeader()" src/index.ts` prints 0; the gate test passes |
| The 8 `dual_mem_*` tools, the prompt sections, `/dual-mem` and its subcommands keep their names | `test/integration/loader.test.ts`, `test/integration/command.test.ts`; optional: `node scripts/probe-wire.mjs` prints the same summary before and after |
| No module of this phase is over 1,000 lines | `wc -l` on the new files, noted in the handoff |

Phase 3 landed: `dbf8d50` (step 3.1, `src/status.ts`), `f939fc7` (step 3.2, `src/shared-dream-state.ts`), `4fdd27c` (step 3.3, `src/dream-runtime.ts` and `src/dream-triggers.ts`); recorded in `docs/handoff-2026-12-23-phase3.md`.

## Phase 4 — Idle cost

Measure first; change only what the measurement shows. Decision to record: the poll schedule changes how soon the panel shows another session's dream, and ADR-0032 and ADR-0036 hold today's promise, so the schedule gets a short ADR.

| Step | Change | Proof it landed |
| --- | --- | --- |
| 4.1 | Count file reads per idle minute and per round behind the existing `debug` trace | The numbers go into the ADR before any change |
| 4.2 | Poll backoff: 1 s while a dream is active or a request is pending; doubling up to 60 s while the shared state is idle; one immediate poll on `agent_settled` and on a leadership change | New `test/unit/shared-state-poll.test.ts` with fake timers |
| 4.3 | Only if 4.1 shows a cost: let `buildStatus` reuse the snapshot the round already built; then backlog C items 1 and 3 | One test per change; numbers before and after in the ADR |

Acceptance:

| Behaviour | Proof |
| --- | --- |
| An idle session stops polling once the backoff reaches its cap | `test/unit/shared-state-poll.test.ts` |
| While a dream is active, another session's progress shows within one 1 s interval | Same test |
| A leadership change or `agent_settled` triggers one immediate poll | Same test |
| No per-round change lands without a before and after number | The ADR |

Phase 4 landed: `9d8aef5` (step 4.2 poll backoff, `IDLE_POLL_CAP_MS = 60_000`; idle reads 60/min fall to 1/min) and `da9dfd0` ([ADR-0069](adr/0069-shared-state-poll-backoff.md), with the step 4.1 numbers and the reason step 4.3 was skipped); recorded in `docs/handoff-2026-12-23-phase4.md`.

## Phase 5 — Deferred splits

Not scheduled for the remaining files. Finding 10 names the six files; the scope table gives the unlock condition. The first slice landed: `src/dream.ts` was split into prompt (`src/dream-prompt.ts`), validation (`src/dream-validation.ts`), journal (`src/dream-journal.ts`) and run (`src/dream-run.ts`) with no compatibility barrel, recorded in [ADR-0077](adr/0077-dream-module-split.md). The second slice landed: `src/commands/memory.ts` became a thin dispatcher plus grammar, completion, formatting, libraries and explicit handler modules under `src/commands/`, recorded in [ADR-0087](adr/0087-command-module-split.md). The next slices remain `src/dream-tools.ts` and the two UI panels. Pure moves, proven as in phase 3.

## Order

- Phase 1 first: it restores the hook every later phase relies on.
- Phase 2 next: the only phase that closes a data-loss gap.
- Phase 3 after phase 2: pure refactor; step 4.2 may start once step 3.2 has landed.
- Phase 4 last among the scheduled phases.
- Phase 5 never on its own.

## Risks

- Two plugin versions on one data directory during the release of phase 2: lock paths stay, and steps 2.3 and 2.4 ship together.
- Windows can refuse a `rename` onto an open file; `renameWithRetry` already retries `EPERM`, `EACCES` and `EBUSY` (`TRANSIENT_FS_RETRY_CODES` in `src/file-lock.ts`), and the four new sites get it with the helper.
- The evidence ages: every phase opens by re-reading its cited lines.

## Open questions

| # | Question | Resolved |
| --- | --- | --- |
| 1 | Which phases get the go | Phases 1 to 4 approved and landed 2026-12-23; phase 5 not scheduled |
| 2 | Phase 2 lock: owner token with refresh (proposed), or only a longer stale window (cheaper, still unsafe past the window) | Owner token with heartbeat and token-checked stale-lock takeover (ADR-0065) |
| 3 | Whether phase 5 is wanted at all | Not scheduled; it stays "never on its own" |
