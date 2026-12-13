---
type: source
title: "Observation: pi-dual-mem 规则记进 transcript 但到不了模型：疑 billion-context stableSystem"
tags:
  - pi-dual-mem
  - billion-context
  - cache-guardian
  - system-prompt
  - debugging
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-规则记进-transcript-但到不了模型-疑-billion-context-stables
relevance: high
observed_at: 2026-12-13T05:18:26.503Z
source_context: 排查规则注入到不了模型，上下文将满时落盘
---

# ⭐ Observation: pi-dual-mem 规则记进 transcript 但到不了模型：疑 billion-context stableSystem

2026-12-13 进展：根因 1（factory 阶段调 `pi.getSettings()` 致扩展加载失败）已由 6a6fae8 修复并推送（origin/main 239c10f）。仍未解决的是根因 2：pi 已把 `memory_guidance` 记进 transcript，但模型看不到，新旧会话一致，且扩展加的 custom sections（ponytail、pretty-task、codemode、memory_guidance）一律不可见。证据：新会话 `…/2026-12-12T22-03-27-643Z_01a26c48-4e1b-730a-8b91-6f54ca1ff5bd.jsonl` 首条 system message 含 memory_guidance，turn 2 模型答没有；cache-guard-turn 显示新会话首轮 cacheRead 51328、hitPct 100%，说明实际发出的提示词与此前请求字节相同。候选原因：billion-context 的 stableSystem（`dist/chunks/bili-KKNVCWT4.js` 里 `stableSystem.${surface}`、`buildRequest(coreMessages,systemPrompt,body)`、`messages.unshift({role:"system",content:outerSystem})`）复用旧提示词；cache-guardian 的 golden 冻结（`extensions/cache-guardian.ts:194-197`，`PI_CACHE_GUARD_NO_PROMPT_REWRITE=1`）只能解释第 2 轮以后。settings.json packages 顺序：cache-guardian 47、pi-pretty-task 75、billion-context 82、pi-dual-mem 94。pi-pretty-task 用同一机制（`src/index.ts:667-668` before_agent_start 写 sections）。完整证据、探针脚本说明和下一步见 `/home/shui4/.pi/agent/git/github.com/mystery4f/pi-dual-mem/.tmp/handoff-rules-injection.md`。

*Relevance: high*
*Context: 排查规则注入到不了模型，上下文将满时落盘*
*Tags: pi-dual-mem billion-context cache-guardian system-prompt debugging*

---
*Observed: 2026-12-13T05:18:26.503Z*

*Superseded 2026-12-13*: 对 billion-context 的怀疑已被推翻（`BILI_STABLE_SYSTEM_ANCHOR` 未设置，不加载它也复现）。根因 2 是 pi-skill-gate 和 persona 每轮冻结提示词，已由 74f133e 修复并验收，见 [[sources/obs-2026-12-13-pi-dual-mem-规则被冻结提示词丢掉-根因是-pi-skill-gate-和-persona]] 与 [[sources/obs-2026-12-13-规则注入修复-74f133e-验收通过-冻结提示词后追加记忆三段]]。
