---
type: synthesis
title: pi 冻结提示词总图：谁冻结、谁丢段、怎么修、怎么测
created: 2026-12-13
updated: 2026-12-13
---

# pi 冻结提示词总图

一句话：pi 的系统提示词是每轮拼出来的若干段。只要 package 顺序里靠前的某个扩展在 `before_agent_start` 返回了 `{ systemPrompt }`，本轮提示词就被钉死成一段文本，后面只往 `sections` 里写的扩展全部白写。问题不在后写者，在顺序，新会话也救不了。

## 装配链路（pi 1.9.1，读源码核实）

- 每轮开始前，执行器按 package 顺序逐个调用处理函数（`dist/core/extensions/runner.js` 的 `emitBeforeAgentStart`）。每个处理函数拿到同一个 `currentOptions` 对象，`event.systemPrompt` 是按它即时渲染的取值器。
- 处理函数返回 `{ systemPrompt }` 时，执行器把它写进 `currentOptions.forceSystemPrompt`；`buildSystemPromptState` 看到 `forceSystemPrompt` 有值就只返回这段文本，不再拼段。
- 只写 `sections` 的扩展在没被冻结时正常生效：段名必须匹配 `/^[a-z][a-z0-9_-]*$/`，每段渲染成 `<段名>` 换行内容换行 `</段名>`，空内容不渲染。
- 冻结后的文本作为第一条 system 消息发给模型，并且不记进会话记录。所以「会话记录里有这一段」不能证明「模型看到了」。

## 三类「写了但没到」和各自的证据

- 加载即失败：factory 阶段调了动作方法（例如 `pi.getSettings()`）。加载器在 factory 阶段给的是会抛错的占位函数，整个扩展被丢弃，工具、命令、段全没了。真实加载器报 `Failed to load extension: Extension runtime not initialized. Action methods cannot be called during extension loading.` → [[sources/obs-2026-12-12-pi-dual-mem-规则未注入根因-factory-阶段调-getsettings-导致扩展加载失败]]
- 被前面的扩展冻结：本机至少 12 个扩展会返回 `{ systemPrompt }`，最早的在 package 顺序第 6 位。 → [[sources/obs-2026-12-13-pi-dual-mem-规则被冻结提示词丢掉-根因是-pi-skill-gate-和-persona]]、[[sources/obs-2026-12-13-冻结系统提示词的扩展至少-12-个-最早是-pi-extensions-第-6-位]]
- 自己的守卫误判：用「文本里有没有某个裸标签」判断「我的段在不在」，而别的扩展正文里恰好提到了这个标签，守卫恒真，段永远不追加。 → [[sources/obs-2026-12-13-pi-pretty-task-24bb93d-线路通过-pi-dual-mem-冻结追加暂不加幂等守卫及理由]]

## 两种写法

- 写段（默认）：给 `event.systemPromptOptions.sections` 加一项。没被冻结时这是唯一正路，会话记录能看到段的变化。
- 冻结时追加：处理函数里读当前冻结文本，把自己的段追加进去，再返回 `{ systemPrompt }`。读 `event.systemPromptOptions.forceSystemPrompt`（pi-dual-mem 的写法）和读 `event.systemPrompt`（pi-pretty-task 的写法）是同一时刻的同一状态，两种读法等价。 → [[sources/obs-2026-12-13-pi-pretty-task-790fac9-线路验收通过-两种冻结提示词读法等价]]
- 追加前只补缺的段：拿完整的渲染块去比对，不看裸标签。 → [[sources/obs-2026-12-13-pi-dual-mem-adr-0011-冻结提示词只补缺失段-按完整段匹配]]
- 通用做法已写进 pi-plugin 技能链。 → [[sources/obs-2026-12-13-pi-plugin-tools-技能补上系统提示词的两套注入做法]]

## 怎么测（pi-dual-mem 仓库里已转正的三件工具）

- `npm run probe:load`：用 pi 真实加载器只加载本包，扩展没加载上就退出 1。单元测试跑在假 pi 上，看不到「整个扩展被丢弃」。
- `npm run probe:wire -- <标签> <包名>...`：真实会话加本地桩模型，不调真模型；按 settings.json 顺序加载指定包，打印每个请求里系统提示词的顶层标签，请求体存在 `.tmp/wire/`。
- `npm run probe:scan -- <会话.jsonl> [条数]`：读历史会话记录，列出系统段的新增与移除。
- 判断口径：改提示词装配的提交，以线路探针的标签为准，不以单元测试为准。

## 还没解决的

- 挪 package 顺序解决不了问题（会冻结的至少 12 个）。每个受害扩展要自己学会在冻结时返回 `{ systemPrompt }`。
- pi-adr 的 ADR 段、pi-skillbutler 的技能覆盖层今天仍可能被丢；后者本机没有偏好文件，没有可见损失。 → [[sources/obs-2026-12-13-pi-skillbutler-覆盖层在冻结提示词下不生效-但本机没有偏好文件-今天无损失]]
- 取证陷阱：交互记录里的 `systemPromptLength` 只是处理函数当时的冻结文本长度；带截断的 trace 文件里搜标签必然假阴性。
- 已被推翻的旧结论留作教训：曾怀疑 billion-context 改写了提示词，实际是冻结。 → [[sources/obs-2026-12-13-pi-dual-mem-规则记进-transcript-但到不了模型-疑-billion-context-stables]]
