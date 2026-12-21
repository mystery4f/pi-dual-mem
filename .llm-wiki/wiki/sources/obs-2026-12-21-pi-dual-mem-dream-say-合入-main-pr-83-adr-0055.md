---
type: source
title: "Observation: pi-dual-mem dream-say 合入 main（PR #83，ADR-0055）"
tags:
  - pi-dual-mem
  - dream-say
  - dream
  - ADR-0055
  - PR-83
status: observation
created: 2026-12-21
updated: 2026-12-21
slug: obs-2026-12-21-pi-dual-mem-dream-say-合入-main-pr-83-adr-0055
relevance: medium
observed_at: 2026-12-21T14:17:51.329Z
source_context: dream-say implementation reviewed, fixed and merged
---

# 🔍 Observation: pi-dual-mem dream-say 合入 main（PR #83，ADR-0055）

pi-dual-mem PR #83 merged to main (5e65c91): `/dual-mem dream-say <text...>` (ADR-0055) appends a message to a running dream as a mid-run `<round-request>` steer via `conversation.submit({ whenBusy: "steer", whenIdle: "reject" })`; no live run here + fresh active record of another session → notice only; otherwise starts a manual round like `dream-run <text>`. `settleSteers()` reports each steer `placed` by comparing its entry id with the settled answer id; placed → `lastRun.steers` (`Last run steers: <n>`), unplaced → `DreamJournalEntry.pendingRequest` consumed by the next round without a manual request; a failed round keeps the carried request for dream-retry. Review round caught two worker slips: an unconditional end-of-run notice "Steers carried: N" (counted placed steers under the wrong label) and `consumedCarriedRequest` set before `executor.run`. Worker t13g on magpie/opencode-go/deepseek-v4.1-flash high; verify 953 passed | 1 skipped; worktree, remote/local branch and .tmp briefs removed; workers t13d/t13f/t13g closed.

*Relevance: medium*
*Context: dream-say implementation reviewed, fixed and merged*
*Tags: pi-dual-mem dream-say dream ADR-0055 PR-83*

---
*Observed: 2026-12-21T14:17:51.329Z*
