---
type: source
title: "Observation: Light dream turn cap raised to 16 and turn_limit no longer retried"
tags:
  - pi-dual-mem
  - dream
  - turn_limit
status: observation
created: 2027-01-01
updated: 2027-01-01
slug: obs-2027-01-01-light-dream-turn-cap-raised-to-16-and-turn-limit-no-longer-r
relevance: medium
observed_at: 2027-01-01T06:31:00.481Z
source_context: pi-dual-mem light dream turn_limit fix
---

# 🔍 Observation: Light dream turn cap raised to 16 and turn_limit no longer retried

pi-dual-mem 轻量 session-end dream 8 轮工具预算在 133 条记录窗口下不够用：模型 8 轮全在读数据，一次提案都没提就撞 turn_limit，重试 3 次从零重走同样路径。已改 DREAM_LIGHT_MAX_TOOL_TURNS 8→16，轻量指令补 Limited turns 提醒（与 full 共用常量 LIMITED_TURNS_RULE），turn_limit 改为不可重试（DreamExecutorError.retryable，isRetryableDreamFailure 检查），ADR-0134 取代 ADR-0119 的 8 轮行。commit 00de843，npm run verify 绿。

*Relevance: medium*
*Context: pi-dual-mem light dream turn_limit fix*
*Tags: pi-dual-mem dream turn_limit*

---
*Observed: 2027-01-01T06:31:00.481Z*
