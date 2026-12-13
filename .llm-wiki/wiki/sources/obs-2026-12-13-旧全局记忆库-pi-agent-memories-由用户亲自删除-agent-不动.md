---
type: source
title: "Observation: 旧全局记忆库 ~/.pi/agent/memories 由用户亲自删除，agent 不动"
tags:
  - pi-dual-mem
  - memory
  - retired-store
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-旧全局记忆库-pi-agent-memories-由用户亲自删除-agent-不动
relevance: medium
observed_at: 2026-12-13T14:37:47.561Z
source_context: 旧记忆库清理
---

# 🔍 Observation: 旧全局记忆库 ~/.pi/agent/memories 由用户亲自删除，agent 不动

2026-12-13 用户原话「旧的我自己来删除，你别动」，对象是退役插件 @amaster.ai/pi-memory 的全局库目录 `~/.pi/agent/memories`（MEMORY.md、USER.md、dreaming-state.json）。此前 agent 已在用户同意下删除了另一个退役库 `~/.local/share/simple-memory`；这一个用户要亲自删，任何 agent 不得代删。规则已写进 `~/.agents/skills/pi-memory-stores/SKILL.md` 2.1 的 Retired stores 一节（「The user removes a retired store personally」），并同步说明 yandy 库只在迁完的那台机器上消失、其他机器还在。

*Relevance: medium*
*Context: 旧记忆库清理*
*Tags: pi-dual-mem memory retired-store*

---
*Observed: 2026-12-13T14:37:47.561Z*
