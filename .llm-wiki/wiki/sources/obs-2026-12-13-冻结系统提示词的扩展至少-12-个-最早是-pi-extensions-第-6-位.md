---
type: source
title: "Observation: 冻结系统提示词的扩展至少 12 个，最早是 pi-extensions 第 6 位"
tags:
  - pi
  - system-prompt
  - freeze
  - before_agent_start
  - packages-order
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-冻结系统提示词的扩展至少-12-个-最早是-pi-extensions-第-6-位
relevance: high
observed_at: 2026-12-13T10:21:17.294Z
source_context: "处理待办 #3（挪 packages 顺序）前的核查"
---

# ⭐ Observation: 冻结系统提示词的扩展至少 12 个，最早是 pi-extensions 第 6 位

纠正此前的根因表述（2026-12-13）：冻结系统提示词的不只是 pi-skill-gate 和 persona。逐包扫描 ~/.pi/agent/settings.json 的 95 个 packages 里带 before_agent_start 的扩展后，返回 { systemPrompt } 的至少 12 个，按加载顺序：pi-add-dir（2，有注入时）、pi-extensions（6，src/extensions/extra-agents-files.ts:308-319，只要有上下文文件就每轮返回，是本机最早的冻结者；同包的 codegraph-guidance.ts:44-52 也返回）、pi-ex-command（10，有指令模板时）、pi-worktree（14，条件）、pi-codegraph-enhanced（22，条件）、ponytail（24，pi-extension/index.js:246-251）、pi-skill-gate（26）、pi-cache-guardian（47，extensions/cache-guardian.ts:196-197 提示词与黄金版不同就返回黄金版）、pi-tree-navigator（56，extensions/navigate-tree/index.ts:1269-1270 工具启用时返回 `${event.systemPrompt}\n\n${ANCHOR_MANDATE}`）、pi-skill-palette（58，有置顶技能时，index.ts:1027）、pi-pretty-task（75，已修）、persona（93）。因此「把 skill-gate 和 persona 挪到 packages 末尾」修不了任何东西：排在第 6 位之后的只写 sections 的扩展照样到不了模型。正确做法仍是每个写段的扩展自己处理冻结提示词（pi-dual-mem 74f133e、pi-pretty-task 24bb93d、context-mode、billion-context、llm-wiki、tree-navigator 都这样做）。
由此确认的受害扩展：@nicknisi/pi-adr（68）dist/index.js:66-77 只写 sections[SECTION]，ADR 段丢失；pi-skillbutler（77）src/index.ts:160-168 的 applyOverlay 只改 systemPromptOptions 再返回 { message }，技能覆盖层疑似丢失（未做线路验证）。
方法：用临时脚本（.tmp/ 下，已删）按 settings.json 的 packages 顺序解析每个包的安装目录（npm: → ~/.pi/agent/npm/node_modules/<name>，git: → ~/.pi/agent/git/<...>），读 package.json 的 pi.extensions，在 src、dist、lib、extensions 下找含 before_agent_start 的文件，打印其后 9000 字符内涉及 systemPrompt、forceSystemPrompt、sections、return { 的行；正则只能粗分，结论要靠读那几行。扫描发现带 before_agent_start 的活跃扩展 30 个左右；5 个包目录缺失（pi-packages-manager、pi-flow-composer、pi-loop、pi-screenplay、以及写法特殊的 pi-dual-mem）。

*Relevance: high*
*Context: 处理待办 #3（挪 packages 顺序）前的核查*
*Tags: pi system-prompt freeze before_agent_start packages-order*

---
*Observed: 2026-12-13T10:21:17.294Z*
