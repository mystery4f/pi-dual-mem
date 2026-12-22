---
type: source
title: "Observation: Status widget capture stats moved to folded line"
tags:
  - pi-dual-mem
  - widget
  - status
status: observation
created: 2026-12-22
updated: 2026-12-22
slug: obs-2026-12-22-status-widget-capture-stats-moved-to-folded-line
relevance: medium
observed_at: 2026-12-22T13:44:43.926Z
source_context: pi-dual-mem status widget layout change
---

# 🔍 Observation: Status widget capture stats moved to folded line

Status widget: capture stats (e.g. "capture N active") moved from the expanded card to the folded line in src/ui/status-widget.ts (FoldedStatus.capture), built in src/index.ts buildStatus. Drop order when narrow: domains first, then capture, pending and usage kept. Tests updated: test/unit/status-widget.test.ts, test/integration/capture-scan.test.ts; npm run verify green (1029 passed).

*Relevance: medium*
*Context: pi-dual-mem status widget layout change*
*Tags: pi-dual-mem widget status*

---
*Observed: 2026-12-22T13:44:43.926Z*
