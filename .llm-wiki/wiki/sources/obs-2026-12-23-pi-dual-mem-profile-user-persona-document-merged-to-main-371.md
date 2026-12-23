---
type: source
title: "Observation: pi-dual-mem profile user-persona document merged to main 3715b7c"
tags:
  - pi-dual-mem
  - profile
  - user-persona
  - ADR-0070
  - dream
  - direct-write
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-dual-mem-profile-user-persona-document-merged-to-main-371
relevance: medium
observed_at: 2026-12-23T13:26:36.176Z
source_context: Accepting the profile-document worker report and merging into main before shutdown
---

# 🔍 Observation: pi-dual-mem profile user-persona document merged to main 3715b7c

Profile document branch feat/profile-document landed on main 3715b7c (fast-forward, pushed, worktree + branch deleted, worker t16j killed). Worker report: verify=0, check_english=0. Commits: 29c7a9c feat: make profile library a single user-persona document; f9226e5 docs: ADR-0070 + sync; 90d7cc6 test: pin profile document rule block in unit dream tests; 3715b7c handoff.

What changed (ADR-0070, docs/adr/0070-profile-as-one-persona-document.md; handoff docs/handoff-2026-12-23-profile-document.md):
- The profile library is ONE entry named user-persona written as a first-person user portrait ("I am ..."), five sections: core focus, thinking/working style, communication style, strengths/blind spots, agent collaboration guide. Evidence-based only; inferred habits separated from stated preferences.
- Injection shows only a one-line summary per section (src/injection-budget.ts, src/injection.ts), so the full document never enters the prompt.
- src/bundle-transaction.ts gained a direct-write path for that document name (profile writePolicy stays confirm by default; the exception is only for user-persona), so the dream agent's persona output lands without the pending panel. src/dream-tools.ts, src/dream.ts, src/dream-proposals.ts, src/bundle-store.ts, src/library-descriptions.ts, src/tools/upsert.ts touched; wrong-name upserts into profile are refused.
- Tests: test/unit/profile-document.test.ts (302 lines) plus pins in test/unit/dream.test.ts, test/unit/tool.test.ts, test/integration/dream.test.ts, test/integration/injection.test.ts. README ADR range now 0070; skills/pi-dual-mem/SKILL.md synced.

User instruction recorded in the ADR: profile is a "what kind of person I am" portrait, not a list of habits; the user explicitly said the [profile][preference] entry style is being retired.

*Relevance: medium*
*Context: Accepting the profile-document worker report and merging into main before shutdown*
*Tags: pi-dual-mem profile user-persona ADR-0070 dream direct-write*

---
*Observed: 2026-12-23T13:26:36.176Z*
