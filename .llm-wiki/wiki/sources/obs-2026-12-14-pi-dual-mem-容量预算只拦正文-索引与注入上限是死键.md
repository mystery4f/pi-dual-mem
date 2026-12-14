---
type: source
title: "Observation: pi-dual-mem 容量预算只拦正文，索引与注入上限是死键"
status: observation
created: 2026-12-14
updated: 2026-12-14
slug: obs-2026-12-14-pi-dual-mem-容量预算只拦正文-索引与注入上限是死键
relevance: high
observed_at: 2026-12-14T12:31:05.564Z
---

# ⭐ Observation: pi-dual-mem 容量预算只拦正文，索引与注入上限是死键

pi-dual-mem v3 四个预算键的行为（源码实测）：只有 entryBodyCharLimit 被 entry-store.ts:116 硬拒绝（正文超限文案 "Write the overflow into repository docs instead"）；indexCharLimit 仅在 /dual-mem status 与状态栏显示，写入不拒绝；injectionCharLimit 在 config.ts 外零引用（死键）。状态栏 percentOf 用 Math.min(100, …) 封顶，越界不可见。indexCharLimit 是每库独立预算（全局、自身域、每个共享域各 12000），不是总量；状态栏 D 段是各域之和 / (12000 × 域数)，即平均百分比。激活的每个共享域都各自注入，注入总量因此没有上限。

*Relevance: high*

---
*Observed: 2026-12-14T12:31:05.564Z*
