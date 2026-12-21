---
type: source
title: "Observation: pi-dual-mem 四项改动合入 main（PR #79–#82）"
tags:
  - pi-dual-mem
  - merge
  - adr
  - dream-run
  - recall
status: observation
created: 2026-12-21
updated: 2026-12-21
slug: obs-2026-12-21-pi-dual-mem-四项改动合入-main-pr-79-82
relevance: medium
observed_at: 2026-12-21T13:00:24.203Z
source_context: 收尾：记录本轮合入结果与 ADR 索引
---

# 🔍 Observation: pi-dual-mem 四项改动合入 main（PR #79–#82）

pi-dual-mem 仓库 2026-12-21 合入四项，main 到 b575a82，合并后 `npm run verify` 932 passed | 1 skipped，四个 worktree 与远端分支已删。ADR 对应关系：PR #79 `feat: label Name/Description/Content on the dual_mem_upsert card`（upsert 卡片三个输入框加标签）；PR #80 `feat: accept a round request on /dual-mem dream-run`（ADR-0052：`/dual-mem dream-run <自由文本>` 作为本轮指令，放在 `<memory-data>` 之外的 `<round-request>` 块，只收窄关注点不覆盖准入规则；记入 dream journal 的 `request` 字段，handoff 渲染 `Last run request:`；经 manualRequest 队列透传，dream-retry 不变）；PR #81 `feat: describe built-in domains in the domain index`（ADR-0053）；PR #82 `feat: default confirmed recall to zero`（ADR-0054：`recall.auto.maxConfirmed` 默认 3→0，已确认召回变 opt-in；用户配置 `~/.pi/agent/pi-dual-mem.json` 同步改为 0）。这些改动需 `/reload` 或新会话才生效。

*Relevance: medium*
*Context: 收尾：记录本轮合入结果与 ADR 索引*
*Tags: pi-dual-mem merge adr dream-run recall*

---
*Observed: 2026-12-21T13:00:24.203Z*
