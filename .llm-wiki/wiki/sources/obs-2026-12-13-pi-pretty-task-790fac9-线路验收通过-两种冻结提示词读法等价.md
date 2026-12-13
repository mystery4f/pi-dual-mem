---
type: source
title: "Observation: pi-pretty-task 790fac9 线路验收通过，两种冻结提示词读法等价"
tags:
  - system-prompt
  - injection
  - frozen-prompt
  - verification
  - pi-pretty-task
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-pretty-task-790fac9-线路验收通过-两种冻结提示词读法等价
relevance: medium
observed_at: 2026-12-13T07:22:29.490Z
source_context: 核对 intercom 来信：pi-pretty-task 790fac9 改读 event.systemPrompt 是否意味着 pi-dual-mem 的修法有问题
---

# 🔍 Observation: pi-pretty-task 790fac9 线路验收通过，两种冻结提示词读法等价

pi-pretty-task 会话把修法从读 forceSystemPrompt（c0c13af，照 pi-dual-mem 74f133e）改成读 event.systemPrompt（提交 790fac9），并在它的 docs/adr/0049 里写「第一版线路有段、用户侧看不到」。本仓库核对结论：pi-dual-mem 的 74f133e 不需要跟着改。

证据一（源码）：pi 1.9.1 dist/core/extensions/runner.js:1136-1178 的 emitBeforeAgentStart 先 `const currentOptions = normalizeBuildSystemPromptOptions(systemPromptOptions)`，每个 handler 拿到的是同一个对象 `systemPromptOptions: currentOptions`，而 `event.systemPrompt` 是惰性 getter `buildSystemPrompt(currentOptions)`；handler 结果 `if (result.systemPrompt !== undefined) { currentOptions.forceSystemPrompt = result.systemPrompt; }` 原地改写。所以读 event.systemPromptOptions.forceSystemPrompt 与读 event.systemPrompt 在同一时刻状态相同，冻结场景等价；未冻结时两者都返回 undefined（前者 forceSystemPrompt 为 undefined，后者 prompt 已含本段标签）。

证据二（线路）：.tmp/probe-wire.mjs 变体 E（`env -u SIM_FIX PONYTAIL_DEFAULT_MODE=ultra node .tmp/probe-wire.mjs E @dietrichgebert/ponytail pi-skill-gate pi-cache-guardian pi-pretty-task @isr4el-silv4/persona pi-dual-mem`，pretty-task 工作区 HEAD 790fac9、pi-dual-mem 74f133e）两轮标签均为 tools,rules,docs,model,cwd,ponytail,pretty-task,global_memory,memory_guidance，系统消息 13713 字符；.tmp/wire/E-1-0.json 与 E-2-1.json 里 `<pretty-task>`、`<memory_guidance>`、`<global_memory>` 各 1 次，无 `Failed to load extension`。日志 .tmp/wire-790fac9.log。

证据三（真实会话）：一个在 74f133e 之后 /reload 的会话，模型可见的系统提示词里有 `<memory_guidance>` 九条规则；同一会话没有 `<pretty-task>` 段，因为它 reload 时 pretty-task 的修复还没落地，不是反证。

已通过 intercom 告知 pretty-task 会话（01a26e07），建议它把 ADR-0049 的那句收窄到自己的情况。

*Relevance: medium*
*Context: 核对 intercom 来信：pi-pretty-task 790fac9 改读 event.systemPrompt 是否意味着 pi-dual-mem 的修法有问题*
*Tags: system-prompt injection frozen-prompt verification pi-pretty-task*

---
*Observed: 2026-12-13T07:22:29.490Z*
