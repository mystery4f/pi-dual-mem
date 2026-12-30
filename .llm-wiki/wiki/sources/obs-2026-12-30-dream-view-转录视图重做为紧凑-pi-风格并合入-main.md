---
type: source
title: "Observation: dream-view 转录视图重做为紧凑 pi 风格并合入 main"
tags:
  - dream-view
  - ui
  - dual-mem
  - review-gate
  - adr
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-dream-view-转录视图重做为紧凑-pi-风格并合入-main
relevance: medium
observed_at: 2026-12-30T15:02:18.123Z
source_context: "Restyling the dual-mem dream-view transcript per issue #117"
---

# 🔍 Observation: dream-view 转录视图重做为紧凑 pi 风格并合入 main

Issue #117 merged to main at da68285. dream-view transcript renders one background block per tool call (pi-style one-line call, 3-line preview, run fold behind o), panel has dim separators and one-row footer with scroll readout; ADR is docs/adr/0126-dream-view-restyle.md (renumbered from 0125 after main took 0125). Two independent read-only reviewers (standards + spec) found 4 blocking issues fixed before merge: docs/usage paragraph split the Commands table; the `Dream model` heading was lost for call-only assistant units; a second terminal sanitizer duplicated display-text.ts (now sanitizeTerminalText lives in src/display-text.ts and supersedes ADR-0096 for dream-view); toolResultHeader used the raw tool name. npm run verify exit 0 (1672 passed, 1 skipped) on the merged tree.

*Relevance: medium*
*Context: Restyling the dual-mem dream-view transcript per issue #117*
*Tags: dream-view ui dual-mem review-gate adr*

---
*Observed: 2026-12-30T15:02:18.123Z*
