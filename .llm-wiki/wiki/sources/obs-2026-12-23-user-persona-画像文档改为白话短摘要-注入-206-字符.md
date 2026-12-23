---
type: source
title: "Observation: user-persona 画像文档改为白话短摘要（注入 206 字符）"
tags:
  - pi-dual-mem
  - profile
  - persona
  - injection
  - token
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-user-persona-画像文档改为白话短摘要-注入-206-字符
relevance: medium
observed_at: 2026-12-23T13:55:28.330Z
source_context: 用户批评 profile 画像文档写得漂亮没用，要求白话可吐槽，并抱怨每轮浪费 token
---

# 🔍 Observation: user-persona 画像文档改为白话短摘要（注入 206 字符）

pi-dual-mem 的 profile 画像文档 user-persona 改写为白话吐槽版（813 字，原 3256 字）：五章 heading 缩短（我是谁/怎么做事/怎么说话/毛病/怎么跟我合作），每章 summary 行压到 ~20 字。注入块由 renderProfileSection 渲染，每轮固定为 5 行「- 章节: summary」加一行 full text 提示，改后共 206 字符；doc 全文只在 dual_mem_read 时读取。profile 注入无配置开关，要清零需要改代码。

*Relevance: medium*
*Context: 用户批评 profile 画像文档写得漂亮没用，要求白话可吐槽，并抱怨每轮浪费 token*
*Tags: pi-dual-mem profile persona injection token*

---
*Observed: 2026-12-23T13:55:28.330Z*
