---
type: source
title: "pi-dual-mem widget layout: capture on folded line, inner border on expanded cards"
status: insight
category: ui
created: 2026-12-22
updated: 2026-12-22
slug: pi-dual-mem-widget-layout-capture-folded-inner-border
---

# pi-dual-mem widget layout: capture on folded line, inner border on expanded cards

In `src/ui/status-widget.ts` and `src/ui/panel-widget.ts` of pi-dual-mem:

- The folded status line carries, in order: usage, domains, pending, capture. When narrow, domain count drops first, then capture stats; usage and pending stay. Capture stats ("capture N active") live only on the folded line, not in the expanded card.
- The panel keeps one outer `pi-dual-mem` frame. An expanded card (status or dream progress) gets its own inner border drawn by `PanelWidget.innerBox`; folded rows stay plain. When the inner width is under 6 columns the inner box is skipped.
- Panel mouse row tracking (`lastStatusRows` / `lastProgressRows`) counts rendered rows including inner border rows, so clicks still toggle the right section.

Tests: `test/unit/status-widget.test.ts`, `test/unit/panel-widget.test.ts`, `test/integration/capture-scan.test.ts`, `test/integration/command.test.ts`.

*Category: ui*

---
*Captured: 2026-12-22*

## Related

_Add links to related pages._
