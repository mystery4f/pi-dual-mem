---
type: source
title: "Observation: documenting.md 不加规则句：规则与记忆不重复"
tags:
  - prompt
  - documenting.md
  - dual-mem
  - memory-routing
  - decision
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-documenting-md-不加规则句-规则与记忆不重复
relevance: medium
observed_at: 2026-12-13T14:56:50.178Z
source_context: pi-dual-mem session handoff 接手：回答 documenting.md 是否仍分离规则/记忆/wiki
---

# 🔍 Observation: documenting.md 不加规则句：规则与记忆不重复

2026-12-13 决定：`~/.pi/agent/context/always/documenting.md` 保持现状，不加「A rule, a workflow or a tool route lives in a rules file, never in a memory store: a second copy drifts...」一句。理由：第 6 行已写「Rules live here; decisions, preferences, corrections and traps go to a store」，并声明记忆库规矩来自插件注入的 dual-mem-guidance 段、「nothing about them is repeated here」；拟加句把 dual-mem 的作用域规则（Global 只放跨项目跨机器的个人偏好与通用标准）再抄一遍，属于自造第二份副本。grep `~/.pi/agent/context` 中 `dual_mem|memory store|记忆库|全局库|项目库` 只有 documenting.md:6 一处指针命中，全局上下文里没有第二处记忆规则。边界：规则文件管行为、路由、门禁；记忆库管「人是谁、偏好什么」与「项目里已验证的事实」；wiki 管案例、带理由的决策、模块图。

*Relevance: medium*
*Context: pi-dual-mem session handoff 接手：回答 documenting.md 是否仍分离规则/记忆/wiki*
*Tags: prompt documenting.md dual-mem memory-routing decision*

---
*Observed: 2026-12-13T14:56:50.178Z*
