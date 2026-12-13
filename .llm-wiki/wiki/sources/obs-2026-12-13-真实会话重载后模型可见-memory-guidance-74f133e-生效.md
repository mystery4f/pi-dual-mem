---
type: source
title: "Observation: 真实会话重载后模型可见 memory_guidance：74f133e 生效"
tags:
  - pi-dual-mem
  - system-prompt
  - live-check
  - reload
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-真实会话重载后模型可见-memory-guidance-74f133e-生效
relevance: medium
observed_at: 2026-12-13T05:57:54.871Z
source_context: 重载后确认记忆规则在真实会话里到达模型
---

# 🔍 Observation: 真实会话重载后模型可见 memory_guidance：74f133e 生效

2026-12-13 13:57（本地时间）用户在本会话执行重载后的第一轮：模型侧系统提示词里出现 `<memory_guidance>` 段，内容是九条规则原文（含 dual_mem_read、dual_mem_upsert、dual_mem_move、/memory confirm），位置在 tree-navigator 提示之后、billion-context 压缩说明之前。`<global_memory>` 和 `<project_memory>` 没有出现，因为 dual_mem_read 显示两个库都是 0 条（空段跳过）。pi-pretty-task 的 usage-spec 段模型侧仍看不到，与探针变体 D 里 `<pretty-task>` 0 次一致。结论：74f133e 在真实环境生效，探针结论与真实线路一致；pretty-task 段落丢失仍待用户决定是否把两个冻结者挪到 packages 末尾。

*Relevance: medium*
*Context: 重载后确认记忆规则在真实会话里到达模型*
*Tags: pi-dual-mem system-prompt live-check reload*

---
*Observed: 2026-12-13T05:57:54.871Z*
