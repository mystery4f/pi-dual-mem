---
type: source
title: "Observation: pi-plugin-tools 技能补上系统提示词的两套注入做法"
tags:
  - pi-plugin
  - skill
  - system-prompt
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-plugin-tools-技能补上系统提示词的两套注入做法
relevance: medium
observed_at: 2026-12-13T06:22:15.309Z
source_context: 把冻结系统提示词的教训写进 pi-plugin 技能链
---

# 🔍 Observation: pi-plugin-tools 技能补上系统提示词的两套注入做法

2026-12-13：`~/.agents/skills/pi-plugin-tools` 升到 1.2。`SKILL.md` 的 `### The system prompt surface` 与 `reference/system-prompt.md` 改成两套做法。做法 1（默认）：写 `event.systemPromptOptions.sections.<tag>`，pi 渲染成 `<tag>` 换行内容换行 `</tag>`，空段丢弃，键要匹配 `/^[a-z][a-z0-9_-]*$/` 且不能是 `preamble`，例子是 pi-dual-mem 的 `memory_guidance`。做法 2：处理器返回 `{ systemPrompt }`，只在文本必须排在内置段之前时用；返回即冻结，之后只写 sections 的处理器在线路上全部丢失。前一处理器已冻结时，读 `forceSystemPrompt`，是字符串就按 pi 的格式追加并再次返回 `{ systemPrompt }`。旧文档只教做法 2 的 prepend，没提冻结会吞掉别人的段，已删。段落顺序从有序列表改成箭头链，示例 `<memory_index>` 换成 `<memory_guidance>`。依据：已安装 pi 的 dist/core/system-prompt.js（SYSTEM_PROMPT_SECTION_NAME、buildSystemPromptSections、buildSystemPromptState）、dist/core/extensions/runner.js（emitBeforeAgentStart）、dist/core/agent-session.js（_preparePromptAndToolLoadout）。skill-check 结果：SKILL.md 6 OK / 0 WARN / 0 FAIL。

*Relevance: medium*
*Context: 把冻结系统提示词的教训写进 pi-plugin 技能链*
*Tags: pi-plugin skill system-prompt*

---
*Observed: 2026-12-13T06:22:15.309Z*
