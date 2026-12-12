---
type: source
title: "Observation: pi-dual-mem 规则未注入根因：factory 阶段调 getSettings 导致扩展加载失败"
tags:
  - pi-dual-mem
  - extension-loading
  - getSettings
  - regression
  - root-cause
status: observation
created: 2026-12-12
updated: 2026-12-12
slug: obs-2026-12-12-pi-dual-mem-规则未注入根因-factory-阶段调-getsettings-导致扩展加载失败
relevance: high
observed_at: 2026-12-12T21:53:43.060Z
source_context: 排查用户报告的“规则没注入”，经 intercom 交给实现会话修复并验证
---

# ⭐ Observation: pi-dual-mem 规则未注入根因：factory 阶段调 getSettings 导致扩展加载失败

2026-12-13 根因与修复：pi-dual-mem 的规则（`memory_guidance`）从未注入，不是 `src/injection.ts` 或 `systemPromptOptions.sections` 方案的问题，而是扩展在真实 pi（1.9.1）里加载失败。pi 加载扩展时直接用“动作方法全是抛错桩”的 runtime 跑 factory：`dist/core/extensions/loader.js:111-134`（`getSettings: notInitialized` 在 :132），`initializeExtension` 在 :543-549 `await factory(load.api)`，`Runner.bindCore()` 之后才换成真实现。旧代码 `src/index.ts:31` 在 factory 顶层 `const config = loadConfig(pi.getSettings());` → 报 `Failed to load extension: Extension runtime not initialized. Action methods cannot be called during extension loading.` → 整个扩展被丢弃（无工具、无命令、无 before_agent_start）。88 个测试全绿却没发现，因为测试里的假 `pi` 在 factory 阶段就能返回 settings。修复提交 `6a6fae8 fix: defer settings resolution until extension runtime is bound`：factory 只注册，`ensureConfig()`/`refreshConfig()` 在 `session_start`/首次使用时才调 `pi.getSettings()`，store/resolver 改为 `configure(...)`；新增 `test/integration/loader.test.ts`（真实 `discoverAndLoadExtensions` 加载入口断言 `errors` 为空；`strictFactory` 假 pi 在 factory 阶段对动作方法抛同样的错）。无模型调用的验证方法（可复用）：`.tmp/probe-load.mjs` 用 pi 的 `DefaultResourceLoader` + `SettingsManager.inMemory({packages:[source]})` 走真实加载看 `getExtensions().errors`；`.tmp/probe-e2e.mjs` 用真实 `createAgentSession` + `SessionManager.inMemory()` 建会话后直接 `session.extensionRunner.emit({type:"before_agent_start", systemPrompt, systemPromptOptions: normalizeBuildSystemPromptOptions({})})`，检查 `event.systemPromptOptions.sections`（结果：`global_memory,project_memory,memory_guidance`，guidance 正确，两个记忆段为空串，`pi-dual-mem` 快照 custom entry 写入 1 条）。注意：扩展里注册的假 provider 到不了 `createAgentSession` 的 model runtime（`hasConfiguredAuth` false），所以不要走 `session.prompt()` 做无模型验证。教训：pi 扩展的 factory 里不能调用任何动作方法（getSettings/appendEntry/getActiveTools/setStatus 等）；每次改动加载路径后用真实 loader 跑一遍，再看会话 transcript 的 system message 补丁里有没有目标 section。

*Relevance: high*
*Context: 排查用户报告的“规则没注入”，经 intercom 交给实现会话修复并验证*
*Tags: pi-dual-mem extension-loading getSettings regression root-cause*

---
*Observed: 2026-12-12T21:53:43.060Z*
