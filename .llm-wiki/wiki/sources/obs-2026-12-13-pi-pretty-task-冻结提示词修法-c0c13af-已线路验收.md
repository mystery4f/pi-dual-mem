---
type: source
title: "Observation: pi-pretty-task 冻结提示词修法 c0c13af 已线路验收"
tags:
  - pi-pretty-task
  - frozen-prompt
  - wire-probe
  - intercom
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-pretty-task-冻结提示词修法-c0c13af-已线路验收
relevance: medium
observed_at: 2026-12-13T06:29:14.255Z
source_context: 验收另一会话通过 intercom 交付的 pi-pretty-task 修法
---

# 🔍 Observation: pi-pretty-task 冻结提示词修法 c0c13af 已线路验收

2026-12-13：pi-pretty-task 的 pretty-task 段丢失已修并在线路层验收。提交 c0c13af `fix(prompt): append the usage spec to a frozen system prompt`（仓库 /home/shui4/.pi/agent/git/github.com/mystery4f/pi-pretty-task，作者 mystery4f）：`src/prompt/usage-spec.ts` 新增 `appendUsageSectionToFrozenPrompt`，`src/index.ts` 的 before_agent_start 在 `attachUsageSection` 之后调用它并把返回值交给 pi，测试在 `test/unit/usage-spec.test.ts`、`test/integration/system-prompt-injection.test.ts`、`test/support/extension-harness.ts`，ADR 是 `docs/adr/0049-usage-spec-survives-a-frozen-prompt.md`。安装形式是 settings.json 里的 `git:github.com/mystery4f/pi-pretty-task`，原地加载，不需要安装步骤。线路探针 `/home/shui4/.pi/agent/git/github.com/mystery4f/pi-dual-mem/.tmp/probe-wire.mjs` 变体 E（真实顺序 pi-skill-gate 第 26 位 → pi-cache-guardian 第 47 位 → pi-pretty-task 第 75 位 → persona 第 93 位 → pi-dual-mem 第 94 位）两轮的系统提示词标签都是 tools,rules,docs,model,cwd,ponytail,pretty-task,memory_guidance，`<pretty-task>` 与 `<memory_guidance>` 各 1 次且闭合，无加载、会话、扩展报错。本会话 transcript 里出现过的自定义段还有 codemode（pi 内核写的段，不属于任何 package），探针里 codemode 未启用，未单独在线路验证。目前没有已知的其他受害者；把两个冻结者挪到 packages 末尾只剩兜底意义。运行中的会话要 /reload 或新开才生效。

*Relevance: medium*
*Context: 验收另一会话通过 intercom 交付的 pi-pretty-task 修法*
*Tags: pi-pretty-task frozen-prompt wire-probe intercom*

---
*Observed: 2026-12-13T06:29:14.255Z*
