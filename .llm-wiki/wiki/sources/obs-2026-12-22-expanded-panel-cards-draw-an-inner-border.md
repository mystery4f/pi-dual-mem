---
type: source
title: "Observation: Expanded panel cards draw an inner border"
tags:
  - pi-dual-mem
  - widget
  - panel
status: observation
created: 2026-12-22
updated: 2026-12-22
slug: obs-2026-12-22-expanded-panel-cards-draw-an-inner-border
relevance: medium
observed_at: 2026-12-22T13:53:55.862Z
source_context: pi-dual-mem panel widget inner border
---

# 🔍 Observation: Expanded panel cards draw an inner border

PanelWidget (src/ui/panel-widget.ts) now wraps expanded status and dream-progress cards in an inner border (innerBox helper, width-4 content) inside the outer pi-dual-mem frame; folded rows stay plain. Narrow terminals (innerWidth < 6) skip the inner box. Mouse row tracking still counts boxed rows. Tests updated in test/unit/panel-widget.test.ts and test/integration/command.test.ts; npm run verify green (1030 passed); pushed as 6d28341.

*Relevance: medium*
*Context: pi-dual-mem panel widget inner border*
*Tags: pi-dual-mem widget panel*

---
*Observed: 2026-12-22T13:53:55.862Z*
