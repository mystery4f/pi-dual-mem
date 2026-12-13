---
type: source
title: "Observation: pi-dual-mem v2 自动收集范围草稿：候选复用待确认队列，规则收集零调用，模型收集默认关"
tags:
  - pi-dual-mem
  - v2
  - auto-collection
  - design
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-v2-自动收集范围草稿-候选复用待确认队列-规则收集零调用-模型收集默认关
relevance: medium
observed_at: 2026-12-13T12:20:51.258Z
source_context: "处理 todo #1「v2 自动收集记忆」的范围草稿"
---

# 🔍 Observation: pi-dual-mem v2 自动收集范围草稿：候选复用待确认队列，规则收集零调用，模型收集默认关

写了 `docs/scope-v2.md`（草稿，未提交）回应 issue #8「v2 自动收集记忆」。设计要点：候选（Candidate）复用现有待确认队列 `src/pending.ts` 的 PendingWrite，只多 source 与 evidence 两个字段，不另起状态机；收集器一「规则收集」零模型调用，在 before_agent_start 只扫描用户亲口说的那段，按句找记忆线索词（中英文），默认提议为 project，带跨项目标记才提议 global，一律要人用 /dual-mem confirm 落盘；收集器二「模型收集」默认关，`collect.model` 不填就零调用，填了也只在 session_compact 后跑一次。不做：不经确认写库、自动摘要淘汰（ADR-0007）、读其他会话转录（旧插件 @amaster.ai/pi-memory 的 dream.js 走过：MAX_SESSION_FILES = 32、MAX_SESSION_BYTES = 256 KB、DEFAULT_MIN_HOURS = 24、DEFAULT_MIN_TURNS = 5）、向量去重、自动接受。新增的对外名字只有 `/dual-mem reject`、customType `pi-dual-mem:candidate` 和设置键 `collect.*`，不加工具。验收线 12 条，每条带测试文件。切片顺序：拒绝与来源 → 规则收集 → 模型收集 → 文档与技能。待用户签字的四个问题：规则收集默认开关、模型收集放 v2 还是 v2.1、候选是否跨会话保存、通知用 notify 还是 TUI 卡片。签字前不重置 .pi-plugin-chain-state.md（status 仍是 spec-done）、不建票、不写代码。已核实的 pi 接口：`ctx.ui.notify(message, type)`（types.d.ts:97）、`pi.registerMessageRenderer(customType, renderer)`（types.d.ts:1301）、`modelRegistry`（types.d.ts:251）；生命周期事件里有 session_compact、session_shutdown、agent_end、agent_settled。

*Relevance: medium*
*Context: 处理 todo #1「v2 自动收集记忆」的范围草稿*
*Tags: pi-dual-mem v2 auto-collection design*

---
*Observed: 2026-12-13T12:20:51.258Z*
