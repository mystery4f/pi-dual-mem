---
type: source
title: "Observation: pi-dual-mem v1 已安装并禁用旧记忆插件"
tags:
  - pi-dual-mem
  - settings
  - install
  - memory-plugins
status: observation
created: 2026-12-12
updated: 2026-12-12
slug: obs-2026-12-12-pi-dual-mem-v1-已安装并禁用旧记忆插件
relevance: high
observed_at: 2026-12-12T20:23:34.837Z
source_context: pi-dual-mem v1 安装配置
---

# ⭐ Observation: pi-dual-mem v1 已安装并禁用旧记忆插件

2026-12-13：本地插件 `/home/shui4/.pi/agent/git/github.com/mystery4f/pi-dual-mem` 已通过 `pi install` 写入 `~/.pi/agent/settings.json` 的 `packages`；`pi list` 显示为 `git/github.com/mystery4f/pi-dual-mem`。旧 `@yandy0725/pi-memory` 与 `@amaster.ai/pi-memory` 已改为对象形式并设置 `extensions/skills/prompts/themes: []`，`pi list` 标记为 `(filtered)`，从而禁用其资源。v1 验收：`npm run verify` exit 0，12 files / 73 tests；代码 commit `cb1d271`，状态记录 commit `63ea5e6`。当前 pi 会话已安排 reload。

*Relevance: high*
*Context: pi-dual-mem v1 安装配置*
*Tags: pi-dual-mem settings install memory-plugins*

---
*Observed: 2026-12-12T20:23:34.837Z*
