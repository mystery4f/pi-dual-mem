---
type: source
title: "Observation: pi-dual-mem 规则被冻结提示词丢掉：根因是 pi-skill-gate 和 persona"
tags:
  - pi-dual-mem
  - injection
  - root-cause
  - before_agent_start
  - skill-gate
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-规则被冻结提示词丢掉-根因是-pi-skill-gate-和-persona
relevance: high
observed_at: 2026-12-13T05:38:59.733Z
source_context: 定位 pi-dual-mem 规则注入不到模型的根因 2
---

# ⭐ Observation: pi-dual-mem 规则被冻结提示词丢掉：根因是 pi-skill-gate 和 persona

根因：`npm:pi-skill-gate`（~/.pi/agent/settings.json packages 第 26 位，index.ts:315-336）和 `npm:@isr4el-silv4/persona`（第 93 位，index.ts:90-98）每轮在 before_agent_start 里 `return { systemPrompt }`。pi 运行器收到后执行 `currentOptions.forceSystemPrompt = result.systemPrompt`（dist/core/extensions/runner.js:1161-1163），请求只发这段冻结文本（dist/core/system-prompt.js:134-135），之后对 systemPromptOptions.sections 的修改不进请求。pi-dual-mem 排在第 94 位、只写 sections，所以 transcript 里有 memory_guidance/global_memory/project_memory，线路上没有；pi-pretty-task 的段落（第 75 位）同理被丢。这推翻了此前“疑 billion-context stableSystem”的猜测：BILI_STABLE_SYSTEM_ANCHOR 未设置，不加载 billion-context 也复现；pi-cache-guardian 也无关，单独加载它两轮都在。

验证方式：.tmp/probe-wire.mjs（git 忽略）用真实 SDK 会话按 settings 顺序加载真实包，本地 stub 模型应答，零真实模型调用，请求体存 .tmp/wire/。C0 只装 pi-dual-mem 两轮都有；A2 加 pi-skill-gate 两轮都没有；B2 加 pi-cache-guardian 两轮都有；D 用户全套线路标签 tools,rules,docs,model,cwd,ponytail；D3 加 SIM_FIX=1（包一层 handler 模拟修复）变成 ...,ponytail,memory_guidance，块在最后且只出现一次。

修法：handler 照旧写三段 sections，再读 event.systemPromptOptions.forceSystemPrompt（公开字段 forceSystemPrompt?: string，system-prompt.d.ts:9）；是字符串就把三段按 pi 格式（<name>\ncontent\n</name>，空段跳过，段间 \n\n）追加到冻结文本后再次 return { systemPrompt }；是 undefined 不返回。2026-12-13 已通过 intercom 交给会话 01a26b7c 实现。pi 加载顺序：项目 .pi/extensions/ → ~/.pi/agent/extensions/ → settings extensions 路径 → packages（loader.js:695-720），没有 builtin 注册 before_agent_start。

*Relevance: high*
*Context: 定位 pi-dual-mem 规则注入不到模型的根因 2*
*Tags: pi-dual-mem injection root-cause before_agent_start skill-gate*

---
*Observed: 2026-12-13T05:38:59.733Z*
