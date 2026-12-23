---
type: source
title: "Observation: pi-dual-mem phase 4 idle-cost poll backoff merged to main f653fa1"
tags:
  - pi-dual-mem
  - refactor
  - phase4
  - dream
  - shared-state
  - poll
  - backoff
  - ADR-0069
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-dual-mem-phase-4-idle-cost-poll-backoff-merged-to-main-f6
relevance: medium
observed_at: 2026-12-23T13:21:31.474Z
source_context: Accepting the phase-4 worker report and merging into main
---

# 🔍 Observation: pi-dual-mem phase 4 idle-cost poll backoff merged to main f653fa1

Phase 4 (idle cost) of the pi-dual-mem refactor landed on main f653fa1 (fast-forward from refactor/phase4-idle-cost, pushed; worktree and branch deleted; worker t16h killed).

Worker report: reads_per_idle_min=1 (was 60), step 4.3 skipped (no per-round cost worth a change). Commits: 9d8aef5 perf: back off shared dream-state polling while idle; da9dfd0 ADR-0069; f653fa1 handoff.

Design (ADR-0069, docs/adr/0069-shared-state-poll-backoff.md): the shared dream-state poll in src/shared-dream-state.ts keeps pollMs (1 s) while a dream is active or a request is pending, otherwise doubles each tick up to a 60 s cap (constant, not a config key). setInterval became a chained setTimeout with unref. New pollNow(ctx) resets the backoff and polls once; src/index.ts calls it from the agent_settled handler and on a leadership change. pollMs <= 0 still means no polling. Proof: test/unit/shared-state-poll.test.ts with vitest fake timers (183 lines): idle stops at the cap, active dream shows within one 1 s interval, leadership change / agent_settled trigger one immediate poll.

Verification: worker ran npm run verify exit 0 and check:english exit 0 at f653fa1; main was a fast-forward (main 67eb630 was an ancestor of the branch), so no re-run on main. docs/handoff-2026-12-23-phase4.md written. README ADR range moved to 0069.

Dispatch pattern that worked: ticket named exact lines and files (src/shared-dream-state.ts:39-48/128/142/148-155, src/index.ts:379/640/655/914), demanded 4.1 measurement before any code, made 4.3 conditional on the measured cost, fixed the REPORT line format (HEAD, verify, check_english, branch, reads_per_idle_min, step43). Worker (glm/high) took about 26 minutes wall clock, 2 compress rounds.

*Relevance: medium*
*Context: Accepting the phase-4 worker report and merging into main*
*Tags: pi-dual-mem refactor phase4 dream shared-state poll backoff ADR-0069*

---
*Observed: 2026-12-23T13:21:31.474Z*
