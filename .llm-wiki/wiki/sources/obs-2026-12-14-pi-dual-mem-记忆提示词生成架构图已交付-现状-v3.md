---
type: source
title: "Observation: pi-dual-mem 记忆提示词生成架构图已交付（现状 v3）"
tags:
  - pi-dual-mem
  - architecture-diagram
  - injection
  - snapshot
status: observation
created: 2026-12-14
updated: 2026-12-14
slug: obs-2026-12-14-pi-dual-mem-记忆提示词生成架构图已交付-现状-v3
relevance: medium
observed_at: 2026-12-14T11:38:05.113Z
source_context: 解析 pi-dual-mem 记忆提示词生成并出架构图
---

# 🔍 Observation: pi-dual-mem 记忆提示词生成架构图已交付（现状 v3）

为 pi-dual-mem 当前 v3 记忆提示词生成链路画了五段架构图：docs/memory-prompt-architecture.html。链路：session_start 载配置→before_agent_start→snapshots.ensure 按 sessionId+branch 查冻结快照（闸1）→未命中则 capture 读 global/self/shared 三库索引→memorySections 生成 dual-mem-global/domains/guidance 三段→写 systemPromptOptions.sections→forceSystemPrompt 已冻结则只补缺失整段（闸2）。session_compact 重建快照、session_tree 重置缓存。注入只送 name — description 索引行，正文不进提示。magpie-artifacts MCP 在本机不可用（spawn magpie.exe ENOENT，Linux 主机路径为 Windows），改用 python http.server 127.0.0.1:8791 静态服务 + playwright 校验：scrollWidth==clientWidth==1280、横向溢出元素 0、box 16/node 9/gate 2/table 行 6，控制台仅 favicon 404。

*Relevance: medium*
*Context: 解析 pi-dual-mem 记忆提示词生成并出架构图*
*Tags: pi-dual-mem architecture-diagram injection snapshot*

---
*Observed: 2026-12-14T11:38:05.113Z*
