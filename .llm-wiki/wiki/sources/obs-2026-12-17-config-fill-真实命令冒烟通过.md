---
type: source
title: "Observation: config fill 真实命令冒烟通过"
tags:
  - pi-dual-mem
  - config-fill
  - smoke-test
  - verification
status: observation
created: 2026-12-17
updated: 2026-12-17
slug: obs-2026-12-17-config-fill-真实命令冒烟通过
relevance: high
observed_at: 2026-12-17T14:31:25.080Z
source_context: User executed /dual-mem config fill and we verified the resulting config file
---

# ⭐ Observation: config fill 真实命令冒烟通过

用户实际执行了 `/dual-mem config fill`，只读核验结果：`~/.pi/agent/pi-dual-mem.json` 为 1044 字节、`$schema` 在首位、19 个顶层键；同目录生成 `pi-dual-mem.json.bak`（596 字节，保存原文件 6 个键）。旧有的 6 个键全部保留，`dream.model` 未变；新增 13 个默认键：dataDir、defaultDomains、domains、indexCharLimit、entryBodyCharLimit、descriptionCharLimit、curate.maxPending、capture.assistant、capture.thinking、dream.nightly、semantic.provider、writePolicy、projectAliases。没有键丢失。实际命令冒烟通过；幂等提示与坏 JSON 拒绝由集成/单元测试覆盖。

*Relevance: high*
*Context: User executed /dual-mem config fill and we verified the resulting config file*
*Tags: pi-dual-mem config-fill smoke-test verification*

---
*Observed: 2026-12-17T14:31:25.080Z*
