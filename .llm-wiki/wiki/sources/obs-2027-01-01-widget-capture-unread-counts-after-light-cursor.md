---
type: source
title: "Observation: Widget unread capture counts after the light checkpoint cursor, not lastAttemptCaptureIds"
tags:
  - pi-dual-mem
  - capture
  - dream
  - widget
status: observation
created: 2027-01-01
updated: 2027-01-01
slug: obs-2027-01-01-widget-capture-unread-counts-after-light-cursor
relevance: medium
observed_at: 2027-01-01T07:15:00.000Z
source_context: pi-dual-mem widget capture unread backlog fix
---

# 🔍 Observation: Widget unread capture counts after the light checkpoint cursor, not lastAttemptCaptureIds

状态栏 widget 的 `capture N active` 被当成未读积压（实际是 30 天保留期内存量）。改成未读数时不能用 `DreamCheckpoint.lastAttemptCaptureIds`：它只装最近一次运行扫到的 id（`src/dream-run.ts:1551` = scanIds），而 ADR-0124 后成功运行只扫 `captureCursor` 之后的新记录，第二次运行集合缩水，老的 active 记录会重新算成未读。正确口径是 light checkpoint 的 `captureCursor` 之后的 active 记录（`CaptureStore.recordsAfter`），面板显示 `N unread`，归零隐藏（commit 434d8b5，ADR-0137）。

*Relevance: medium*
*Context: pi-dual-mem widget capture unread backlog fix*
*Tags: pi-dual-mem capture dream widget*

---
*Observed: 2027-01-01T07:15:00.000Z*
