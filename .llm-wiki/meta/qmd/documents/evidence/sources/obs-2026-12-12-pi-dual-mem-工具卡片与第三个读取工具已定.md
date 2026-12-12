---
type: source
title: "Observation: pi-dual-mem 工具卡片与第三个读取工具已定"
tags:
  - pi-dual-mem
  - spec
  - ui
  - tool-card
status: observation
created: 2026-12-12
updated: 2026-12-12
slug: obs-2026-12-12-pi-dual-mem-工具卡片与第三个读取工具已定
relevance: medium
observed_at: 2026-12-12T16:43:46.716Z
source_context: pi-dual-mem Phase 1 spec — 工具 UI 决策
---

# 🔍 Observation: pi-dual-mem 工具卡片与第三个读取工具已定

2026-12-13 用户确认保留 `dual_mem_read` 作为第三个工具，并要求三个 `dual_mem_` 工具的调用展示突出类型（category）与作用域（scope），采用卡片形式而非默认原始 UI。已写入 `docs/adr/0008-tool-call-cards.md`，同步到 `docs/scope-v1.md`（做表与验收线）和 `docs/tools-v1.md`（卡片展示与草图）。实现方向：三个工具都注册 `renderCall`/`renderResult`、`renderShell: "self"`，共用 `src/ui/memory-card.ts` 卡片组件；首行工具名 + scope 徽标 + category 徽标，默认摘要，展开看全文。

*Relevance: medium*
*Context: pi-dual-mem Phase 1 spec — 工具 UI 决策*
*Tags: pi-dual-mem spec ui tool-card*

---
*Observed: 2026-12-12T16:43:46.716Z*
