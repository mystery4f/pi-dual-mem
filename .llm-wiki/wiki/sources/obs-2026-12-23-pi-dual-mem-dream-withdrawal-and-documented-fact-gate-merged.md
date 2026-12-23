---
type: source
title: "Observation: pi-dual-mem dream withdrawal and documented-fact gate merged"
tags:
  - pi-dual-mem
  - dream
  - adr
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-dual-mem-dream-withdrawal-and-documented-fact-gate-merged
relevance: medium
observed_at: 2026-12-23T04:55:29.425Z
source_context: pi-dual-mem dream proposal withdrawal and documented-fact gate
---

# 🔍 Observation: pi-dual-mem dream withdrawal and documented-fact gate merged

Implemented and merged PR #86 (commits 8ebd583..4274455) in pi-dual-mem: ADR-0062 adds dream proposal withdrawal (`withdrawn` terminal state, `dream_withdraw_proposal` for staged/persisted pending bundles) and a documented-fact duplicate gate over repo docs. Two independent reviewers found no blocking issues; follow-up fixed exact phrase line mapping (UTF-16 alignment) and kept withdrawn bundles visible for conflict detection. `npm run verify` passes all gates except the four known Windows symlink EPERM tests in test/unit/capture-clean.test.ts (1039 passed, 5 skipped, 4 failed). Dream still cannot read llm-wiki (recorded as an ADR-0062 known limit).

*Relevance: medium*
*Context: pi-dual-mem dream proposal withdrawal and documented-fact gate*
*Tags: pi-dual-mem dream adr*

---
*Observed: 2026-12-23T04:55:29.425Z*
