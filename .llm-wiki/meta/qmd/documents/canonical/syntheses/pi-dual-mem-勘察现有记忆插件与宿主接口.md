---
type: synthesis
title: pi-dual-mem 勘察：现有记忆插件与宿主接口
created: 2026-12-12
updated: 2026-12-12
---

# pi-dual-mem 勘察：现有记忆插件与宿主接口

阶段 1 的勘察记录。目标是为 pi-dual-mem 的存储、注入与工具形状提供事实依据；所有结论都来自读过的源码或类型声明，不来自印象。

## 来源

| 来源 | 版本 / commit | 读过的文件 | 结论 |
| --- | --- | --- | --- |
| `@amaster.ai/pi-memory`（全局记忆参考） | 安装版 0.1.46；仓库 `https://github.com/TGYD-helige/pi`，子目录 `packages/pi-memory`，commit `a76e904fd1e2782cab4f84c84788e2f6154a9636` | `packages/pi-memory/package.json`、`src/extension.ts`、`src/store.ts`、`README.md` | 两个目标文件 `MEMORY.md` / `USER.md`，条目以 `\n§\n` 分隔（`store.ts:8`），默认 2200 / 1375 字符（`store.ts:58-59`）；4 个 `memory_*` 工具（`extension.ts:149`）；快照通过 `appendEntry` 持久化（`extension.ts:143`），`before_agent_start` 拼接完整 `systemPrompt`（`extension.ts:190`），`session_compact` 刷新（201-208），`session_tree` 重放（211-214）。 |
| `@yandy0725/pi-memory`（项目记忆参考） | 安装版 4.4.2；仓库 `https://github.com/yandy/simple-memory`，子目录 `pi-memory`，commit `a8e164fc429b517b13a6c8118bb3a3b7714961f0` | `pi-memory/package.json`、`index.ts`、`src/inject-pi.ts`、`src/index-source.ts`、`memory-core/src/store/paths.ts`、`memory-core/src/config.ts` | 项目存储 `$XDG_DATA_HOME/simple-memory/<git\|local>/<project>/`；一个记忆一个文件，`MEMORY.md` 为索引（写 200 行 / 25600 B，注入 50 行 / 16384 B）；单个 `memory` 工具（`index.ts:717`）；索引通过 `event.systemPromptOptions.sections['memory_index']` 注入（`index.ts:839`、`:853`，构建在 `:989`）；项目键取 git remote 归一化或绝对路径（`paths.ts:208` 起）。 |
| `@earendil-works/pi-coding-agent` | 1.9.1 | `dist/core/extensions/types.d.ts`、`dist/core/system-prompt.d.ts`、`dist/core/system-prompt.js` | `ToolDefinition`（`types.d.ts:479`）；`BeforeAgentStartEvent.systemPromptOptions` 可变（`:754`）；`BeforeAgentStartEventResult.systemPrompt`（`:1154`）；`registerTool`（`:1280`）；`appendEntry`（`:1326`）；`BuildSystemPromptOptions.sections`（`system-prompt.d.ts:26`）；section 渲染成 `<name>…</name>`（`system-prompt.js:125`）。 |

## 共同做法

- 两者都把系统提示注入当作一等公民，但路径不同：`@amaster` 拼接完整 `systemPrompt`，`@yandy` 写 `systemPromptOptions.sections`。
- 两者都用 `appendEntry` 把快照写进会话，并在 resume / fork 时重放；都把 `session_compact` 当作刷新点。
- 两者都维护“实时磁盘状态”和“会话内冻结提示”两个视图；写入立即落盘，系统提示不立即变化。
- `@yandy` 把项目身份做成稳定目录键；`@amaster` 只做全局，不处理多项目隔离。

## 对 pi-dual-mem 的直接含义

- 采用 `systemPromptOptions.sections`，不重复 `@amaster` 的整体 `systemPrompt` 拼接；section 名固定为 `global_memory`、`project_memory`、`memory_guidance`。
- 采用 `@yandy` 的项目键思路，但 v1 的存储是单文件条目而非每记忆一文件；项目键编码要覆盖 Windows 与 POSIX。
- 采用 `@amaster` 的快照持久化与分支重放模式；`sessionId` 必须校验。
- 工具面是三个 `dual_mem_` 前缀工具（`dual_mem_upsert` / `dual_mem_delete` / `dual_mem_read`）；不复制 4 个 `memory_*` 工具，也不引入 `@yandy` 的索引与搜索。
- v1 不做后台提取、dream、同步与语义搜索；这些是现有实现的能力，不是本插件 v1 的目标。
