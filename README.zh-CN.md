# pi-dual-mem

[English](README.md) | 简体中文

`pi-dual-mem` 是 Pi 的长期记忆扩展。它分四层保存记忆：profile 库保存与模型对话的人是谁、希望怎么做事；全局库保存任何项目都成立的事实；自身域保存当前项目专属的知识；共享域保存跨项目、按主题复用的知识。每条记忆是普通 Markdown 文件；插件只把紧凑索引注入提示词，正文按需读取，并在条目旁边维护来源、使用计数、变更历史和可选的 dream 提案。

## 快速开始

通过 Pi 的包管理器安装：

```bash
pi install git:github.com/mystery4f/pi-dual-mem
```

如果 npm registry 已发布该包，也可以用 `pi install npm:pi-dual-mem`。包的 `package.json` 通过 `pi.extensions` 和 `pi.skills` 声明扩展与技能目录。

要求：Node.js `>=22.19.0`，Pi `^1.9.0`（`@earendil-works/pi-coding-agent` 和 `@earendil-works/pi-tui`，列在 `peerDependencies`），以及一个运行时依赖 `@earendil-works/pi-durable` `1.10.0`（dream 运行时使用）。

装好之后开一个新的 Pi 会话，先跑：

```text
/dual-mem status     查看路径、记忆库、条目数与容量
/dual-mem doctor     只读健康检查
```

要改配置，用 `/dual-mem config` 打开交互式配置面板，或用 `/dual-mem config-fill` 把所有默认值写进配置文件。全局配置在 `<agentDir>/pi-dual-mem.json`（通常是 `~/.pi/agent/pi-dual-mem.json`），记忆数据默认在 `<agentDir>/dual-mem/`。

完整步骤见 [`docs/usage.zh-CN.md`](docs/usage.zh-CN.md)，变更历史见 [`CHANGELOG.md`](CHANGELOG.md)。

## 记忆库

| 库 | 放什么 | 存在哪 |
| --- | --- | --- |
| profile | 用户是谁、希望怎样被对待和协作。只有一份名为 `user-persona` 的画像文档，每轮完整注入（上限 2,000 字符）。 | `dual-mem/profile/entries/` |
| global | 任何项目、任何机器上都成立的个人偏好和标准。 | `dual-mem/global/entries/` |
| 自身域 | 只对当前项目成立的事实，自动激活。 | `dual-mem/domains/self/<项目键>/entries/` |
| 共享域 | 跨项目知识，例如 `pi-plugin`、`git`、`java`、`typescript`。先定义名字，再按项目激活，写入时显式指定域名。 | `dual-mem/domains/shared/<域>/entries/` |

每条记忆有 `name`、`type`（`preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow`）、`description`、`created`、`modified`，正文最多 4,000 字符。

## 功能概览

- **profile 库**：一份基于证据的画像文档，用用户语言、从助手的视角写用户。属于人的事实第一次出现就收录；点名工具、命令、路径的操作规则绝不进 profile。
- **全局库与领域库**：一个全局库，加每个项目自动激活的自身域，以及显式或自动激活的共享域。内置域 `pi-plugin`、`git`、`java`、`typescript` 随插件发布；同名用户定义会覆盖内置定义。
- **只注入索引**：注入提示词的只有条目名、描述、分类和使用信息，profile 画像文档除外（完整注入）。新写入的条目在下次会话、压缩上下文或 `/dual-mem refresh` 后被模型看到。
- **写入安全**：每个库可配 `writePolicy`（`auto`、`confirm`、`off`），支持待确认提案、交互式复核面板、变更日志、撤销和配置备份。
- **待审复核**：`/dual-mem pending` 每个事务 bundle 一张卡片（旧版单条操作也有一张卡片），带可选拒绝原因，结果持久保存；待审项超过 `pending.expireDays` 天（默认 7）后按系统撤回读取，不产生拒绝反馈，状态栏与面板标题显示最老待审天数。
- **dream 周期（可选）**：配置的模型用只读 `dream_*` 工具调查项目，只暂存待确认的提案 bundle，从不直接写记忆。可手动 `/dual-mem dream-nightly`，也可开夜间或会话结束调度。需要配置 `dream.model`。
- **capture 与可选检索**：可选的 T0 capture 记录对话内容供 dream 扫描；可选语义检索把排序交给外部命令；可选自动召回给每条用户提示追加一段有界只读摘要。
- **诊断**：`/dual-mem status`、`doctor`、`audit`、`search`、`captures`、`feedback`、`quarantine`、`log` 都是只读的（明确的重置和清理命令除外）。

## 命令与工具

扩展注册 `dual_mem_*` 工具（`dual_mem_upsert`、`dual_mem_read`、`dual_mem_list_memories`、`dual_mem_list_pending`、`dual_mem_move`、`dual_mem_delete`、`dual_mem_create_domain`、`dual_mem_update_domain`、`dual_mem_list_domains`）和 `/dual-mem` 命令。

常用 `/dual-mem` 子命令：

| 子命令 | 用途 |
| --- | --- |
| `status [reset]` | 路径、条目数、容量、待审汇总和使用计数；`reset` 清空使用计数文件。 |
| `show [all\|profile\|global\|self\|<域>]` | 打印模型实际看到的注入段落。 |
| `memory` | 编辑器插槽面板，按库浏览和删除条目。 |
| `pending` | 待审提案与 dream bundle 的复核工作台。 |
| `search <查询...>` | 只读词法搜索，返回最相关 5 条。 |
| `domains`、`domain new/update <名字> <描述>` | 管理共享域定义。 |
| `config`、`config-fill` | 交互式配置面板与非交互式默认值补全。 |
| `log [n]`、`undo`、`refresh`、`audit` | 变更历史、撤销、刷新快照和只读审计。 |
| `doctor` | 只读健康检查，附路径与下一步命令。 |
| `captures [clear [archive]]` | 查看 T0 capture 状态；确认后清理 capture 记录。 |
| `dream-nightly [focus...]`、`dream-say`、`dream-retry`、`dream-reset`、`dream-view` | 运行与查看 dream 轮次。 |
| `feedback [n]`、`quarantine [list\|show\|delete] [id]` | 工作模式反馈账本与隔离候选。 |

完整的命令与工具参考见 [`docs/usage.zh-CN.md`](docs/usage.zh-CN.md)。

## 配置

设置放在 `<agentDir>/pi-dual-mem.json`；项目只能在 `<project>/.pi/pi-dual-mem.json` 里设 `domains.active` 和 `writePolicy`。所有键、默认值和含义都在 [`pi-dual-mem.schema.json`](pi-dual-mem.schema.json)，配置文件的 `$schema` 指向它。

| 分组 | 键 | 默认值与说明 |
| --- | --- | --- |
| 存储 | `dataDir` | `<agentDir>/dual-mem` |
| 限额 | `limits.index`、`limits.injection`、`limits.entryBody`、`limits.description` | 12000、30000、4000、200 字符 |
| 写入策略 | `writePolicy.global`、`writePolicy.domain`、`writePolicy.profile` | `auto`、`auto`、`confirm` —— `auto` 直接写，`confirm` 进待审，`off` 拒绝写入 |
| 领域 | `domains.definitions`、`domains.detectors`、`domains.defaults`、`domains.active` | 定义与默认列表为空；`active` 指定加载哪些共享域 |
| 整理 | `curate.heuristics`、`curate.maxPending` | `true`、`5` |
| 待审 | `pending.expireDays` | `7` —— 超过该天数的待审项按系统撤回读取，不产生拒绝反馈 |
| Capture | `capture.assistant`、`capture.thinking`、`capture.window`、`capture.toolCalls.*` | 全部默认关闭，窗口 `120` |
| Dream | `dream.model`、`dream.nightly.*`、`dream.sessionEnd.*`、`dream.candidateSummaryWindow` | 模型为 `null`，两个调度默认关闭，窗口 `120` |
| 检索 | `semantic.provider`、`recall.auto.*` | provider 默认 `null`；自动召回默认关闭 |
| 调试 | `debug.enabled`、`debug.path` | 默认关闭；默认路径 `<dataDir>/debug.log` |
| 项目身份 | `project.key`、`project.aliases` | 未设时由 git remote 推导 |

非法值不会让插件崩溃：启动时逐键警告并回退到默认值。

## 许可

MIT，见 [`LICENSE`](LICENSE)。
