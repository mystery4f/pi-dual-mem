---
type: source
title: "Observation: pi-skillbutler 覆盖层在冻结提示词下不生效，但本机没有偏好文件，今天无损失"
tags:
  - pi-skillbutler
  - frozen-system-prompt
  - pi-dual-mem
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-skillbutler-覆盖层在冻结提示词下不生效-但本机没有偏好文件-今天无损失
relevance: medium
observed_at: 2026-12-13T12:20:51.257Z
source_context: "处理 todo #13「冻结提示词的受害扩展」"
---

# 🔍 Observation: pi-skillbutler 覆盖层在冻结提示词下不生效，但本机没有偏好文件，今天无损失

todo #13 的结论：冻结系统提示词的受害扩展今天不需要修。证据：pi-skillbutler 的 `src/preferences/overlay.ts:30` `applyPreferences` 在 `preferences.size === 0` 时直接返回 `{ applied: false, …}`，不改任何选项；而本机 `~/.pi/agent/skillbutler.yml` 和仓库里的 `.pi/skillbutler.yml` 都不存在（`USER_PREFERENCE_FILE = "skillbutler.yml"` 定义在 `src/paths.ts:11`），所以它的覆盖层本来就是空操作，冻结与否结果相同。要记住的边界：一旦加了偏好文件（隐藏技能或调权重），在 pi-extensions（packages 第 6 位）每轮冻结提示词的环境里，这些偏好不会生效——`src/index.ts:156-183` 的 before_agent_start 只调 `applyOverlay(event.systemPromptOptions, …)` 然后返回 `{ message }`，冻结后 sections 不再渲染。`$name` 解析不受影响：它靠隐藏的自定义消息把技能路径给模型（`buildInvocationText`），不改提示词。pi-adr 在本仓库不触发（`findAdrDir` 找的是 docs/decisions 下的 ADR 文件，本仓库是 docs/adr）。修法留给需要的时候：受害扩展自己在冻结时返回 `{ systemPrompt }`，做法见 pi-plugin-tools 技能的 reference/system-prompt.md。

*Relevance: medium*
*Context: 处理 todo #13「冻结提示词的受害扩展」*
*Tags: pi-skillbutler frozen-system-prompt pi-dual-mem*

---
*Observed: 2026-12-13T12:20:51.257Z*
