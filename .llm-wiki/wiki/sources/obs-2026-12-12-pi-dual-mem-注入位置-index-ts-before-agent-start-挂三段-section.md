---
type: source
title: "Observation: pi-dual-mem 注入位置：index.ts before_agent_start 挂三段 section"
tags:
  - pi-dual-mem
  - injection
  - system-prompt
status: observation
created: 2026-12-12
updated: 2026-12-12
slug: obs-2026-12-12-pi-dual-mem-注入位置-index-ts-before-agent-start-挂三段-section
relevance: medium
observed_at: 2026-12-12T21:21:41.333Z
source_context: 回答用户关于 pi-dual-mem 规范注入位置的追问
---

# 🔍 Observation: pi-dual-mem 注入位置：index.ts before_agent_start 挂三段 section

pi-dual-mem 注入链路（2026-12-13 读源码确认）：`src/injection.ts` 不做注入，只生成文本——`MEMORY_GUIDANCE`（`src/injection.ts:10-20`，九条英文规范的字符串数组）和 `renderMemorySection`（`src/injection.ts:23-29`，把条目排序拼成 `- [category] content`，并用 `neutralizeClosingTags` 把 `</global_memory>` / `</project_memory>` 转义）。真正注入点在 `src/index.ts:68-77`：监听 `before_agent_start`，写入 `event.systemPromptOptions.sections` 的 `global_memory` / `project_memory` / `memory_guidance` 三个键；`session_compact` 时只刷新快照，`memory_guidance` 是常量不随条目变。条目内容不在代码里：全局库 `<dataDir>/global/MEMORY.md`（`src/index.ts:35`），项目库 `<dataDir>/projects/<encodeProjectKey(key)>/MEMORY.md`（`src/project-store.ts:49`），`dataDir` 默认 `join(getAgentDir(), "dual-mem")`（`src/config.ts:136`）。用户问“注入在哪/注入的内容在哪”时直接给这三处行号。

*Relevance: medium*
*Context: 回答用户关于 pi-dual-mem 规范注入位置的追问*
*Tags: pi-dual-mem injection system-prompt*

---
*Observed: 2026-12-12T21:21:41.333Z*
