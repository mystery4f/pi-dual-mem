---
type: source
title: "Observation: pi-dual-mem #38 replay memory-effects evaluation shipped"
tags:
  - pi-dual-mem
  - issue-38
  - eval-replay
  - completion
status: observation
created: 2026-12-17
updated: 2026-12-17
slug: obs-2026-12-17-pi-dual-mem-38-replay-memory-effects-evaluation-shipped
relevance: medium
observed_at: 2026-12-17T13:22:20.432Z
source_context: "pi-dual-mem roadmap issue #38"
---

# 🔍 Observation: pi-dual-mem #38 replay memory-effects evaluation shipped

Implemented issue #38 in mystery4f/pi-dual-mem commit 68b4ff8 (pushed to main): scripts/eval-replay.mjs freezes global/entries, domains, provenance.json, and usage.json into a temp snapshot, seeds tasks with manual provenance, runs memory-on (extension loaded) vs memory-off (no extension) in isolated dirs with write policy off, and writes a report outside memory stores. Added eval/replay/tasks.json (4 synthetic tasks), test/unit/eval-replay.test.ts (9 tests), scripts/eval-replay.d.mts, docs/eval-replay.md (Chinese only), README links, and package script eval:replay. npm run verify passed (53 test files, 411 passed, 1 skipped); issue #38 closed; todo #4 completed. Tests use fake runner, no real model call.

*Relevance: medium*
*Context: pi-dual-mem roadmap issue #38*
*Tags: pi-dual-mem issue-38 eval-replay completion*

---
*Observed: 2026-12-17T13:22:20.432Z*
