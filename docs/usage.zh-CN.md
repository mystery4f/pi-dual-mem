# pi-dual-mem 使用指南

这份指南写给已经装好 pi-dual-mem、想直接上手用的人：日常怎么跟 agent 说、待审提案怎么看、共享域和 dream 怎么管、配置怎么改。

## 安装与验证

用 Pi 的包管理器安装：

```bash
pi install git:github.com/mystery4f/pi-dual-mem
```

npm registry 上有这个包时，`pi install npm:pi-dual-mem` 等价。包带一个运行时依赖 `@earendil-works/pi-durable` `1.10.0`，给 dream 运行时用，Pi 的安装器会随包一起装。

装好之后开一个新的 Pi 会话，检查一下接线：

```text
/dual-mem status
/dual-mem doctor
```

`status` 打印解析后的数据目录、配置文件路径、每个激活记忆库的条目数和字符占用，以及待审汇总（最老待审超过一天时附带最老天数）。`doctor` 是只读健康检查，每个问题会附上建议的下一步命令。扩展自身的检查和测试命令见仓库 README。

配置或提示词文本的改动在下一个新会话生效；`/reload` 会重载扩展，但不会往当前会话补注入内容。

## 模型能看到什么

扩展注册四个提示词段落：

| 段落 | 内容 |
| --- | --- |
| `dual-mem-profile` | profile 库里完整的 `user-persona` 画像文档，上限 2,000 字符，附库路径。 |
| `dual-mem-global` | 全局库索引：每条一行，含分类、名字、描述。 |
| `dual-mem-domains` | 当前激活的各个域，各自带库路径和索引行，包括自动激活的自身域。 |
| `dual-mem-guidance` | 路由和收录规则：一条事实该放哪、怎么读正文、什么时候写之前先问。 |

除了 profile 画像文档，注入的只有索引，从不是条目正文。模型要看正文时用 `dual_mem_read` 现读。

提示词段落是快照。会话里新写的记忆，在下次开新会话、压缩上下文、或 `/dual-mem refresh` 之后模型才看得到。用 `/dual-mem show` 打印模型实际收到的段落，用 `/dual-mem show <profile\|global\|self\|<域>>` 单看一个库。

## 事实该放哪

一共四层库。决定放哪的是事实本身的主题，不是学到它的仓库或会话。

| 库 | 放什么 | 工具里怎么指定 |
| --- | --- | --- |
| profile | 用户是谁、希望怎样被说话和协作：身份背景、语言限制、性格、表达方式、好恶、协作偏好。 | `scope: "profile"`，只有一条，名为 `user-persona` |
| global | 任何项目、任何机器上都成立的个人偏好和标准。 | `scope: "global"` |
| 自身域 | 只对当前项目成立的事实，每个项目自动激活。 | `scope: "domain"` 不填 `domain`，或 `domain: "self"` |
| 共享域 | 换个仓库仍然成立的领域知识，例如 `pi-plugin`、`git`、`java`、`typescript`。 | `scope: "domain"` 加 `domain: "<名字>"` |

每条记忆有一个分类，取 `preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow` 之一；一个短小唯一、直接陈述事实本身的名字（不是日志句子）；一行 `description`；正文最多 4,000 字符。正文只写一条不过时的事实，日志、日期、经过和证据放笔记或 wiki，不进记忆。

模型遵守的收录规则：

- 一条事实只有在新会话读了它会做对事或避开坑时才写入。会话日志、本轮改了什么，不存。
- 属于人的事实第一次出现就进 profile，用用户的语言写，整份文档从助手的视角描述用户。
- 点名工具、命令、文件路径或操作步骤的规则放共享域或全局库，绝不进 profile。
- 领域知识绝不进 global，仓库专属事实绝不进共享域。没有激活的共享域能装时，模型先问再用新域。

### 怎么跟 agent 说

写记忆没有专用语法：用大白话说出事实，模型自己决定存不存、存哪。可以直接说：

```text
记住以后都用中文回我，哪怕我用英文写。
存一条项目规则：部署分支固定是 main。
这个项目你手上有哪些记忆？
把那条全局笔记挪到 typescript 域。
删掉之前那条旧构建命令的记忆。
```

问「你知道什么」时，模型先从已经在提示词里的索引行回答，需要时才读正文。

## 工具

扩展注册九个工具：

| 工具 | 用途 |
| --- | --- |
| `dual_mem_upsert` | 按名字新增或替换一条记忆。参数：`category`、`name`，可选 `content`（新建必填；更新时省略则保留原正文）、`description`、`scope`、`domain`。 |
| `dual_mem_read` | 不带参数读注入索引；带名字读某条匹配记忆的完整正文。参数：可选 `scope`、`domain`、`name`。 |
| `dual_mem_list_memories` | 列出条目的分类、名字、描述、时间戳、源文件和索引占用；支持 `query`、`category`、`scope`、`domain`、`sort`、`limit`、`offset`、`includeBody`。 |
| `dual_mem_list_pending` | 只读列出待审 bundle 和提案的操作、提议内容和原因。参数：可选 `id`、`query`、`limit`、`offset`。 |
| `dual_mem_move` | 把唯一匹配的一条记忆在库之间挪。参数：`from`、`to`，可选 `name` 或 `query`。 |
| `dual_mem_delete` | 按精确 `name` 或唯一匹配的子串 `query` 删除一条。可选 `scope`、`domain`。 |
| `dual_mem_create_domain` | 在用户配置里定义一个共享域。参数：`name`（小写字母、数字、连字符）、`description`。不会在任何项目里激活它。 |
| `dual_mem_update_domain` | 改已定义或内置共享域的描述。参数：`name`、`description`。 |
| `dual_mem_list_domains` | 列出已定义的共享域，含激活状态、条目数和库路径。无参数。 |

`dual_mem_upsert` 遵守目标库的写入策略。`confirm` 下返回待审 id，在 `/dual-mem pending` 里确认之前不会写入；`off` 下直接拒绝并说明原因。更新已有条目时省略 `content` 会保留该条目的原正文；新建条目缺少 `content` 会被拒绝并给出提示。写 profile 新条目必须用名字 `user-persona`，其他新名字会被拒绝并给提示；旧的额外 profile 条目仍可改可删。

## 库与共享域

### 内置共享域

包自带四个共享域，带自动检测。同名用户定义会覆盖内置描述和检测。

| 域 | 什么时候激活 |
| --- | --- |
| `pi-plugin` | 当前目录是 Pi 包 checkout（根 `package.json` 带 `pi` 资源清单）或在 Pi home 里。 |
| `git` | 当前目录在任意 git 仓库里。 |
| `java` | 仓库根有 `pom.xml`、`build.gradle`、`build.gradle.kts`、`settings.gradle` 或 `settings.gradle.kts`。 |
| `typescript` | 仓库根有 `tsconfig.json`，或 `package.json` 依赖 `typescript`。 |

检测到的域对该项目激活并打开对应库。项目配置无法关掉已检测到的内置域；不想加载某个域，就别把它写进 `domains.active`，也别让检测器命中。

### 定义并激活自己的域

用 `dual_mem_create_domain` 或让 agent 建域，或者在 `<agentDir>/pi-dual-mem.json` 的 `domains.definitions` 下加定义。定义里有 `description` 和可选的 `detector`（`.domain.ts` 文件路径，或 `none` 这种内联名字）。

按项目激活有两种办法：

- `<project>/.pi/pi-dual-mem.json`（或用户配置里全局生效）的 `domains.active`：列出该项目始终加载的域名。
- 检测器：`domains.detectors` 下的自定义检测模块，或上面的内置检测。

相关命令：

```text
/dual-mem domains
/dual-mem domain new style-guide "我们 UI 代码的样式规则"
/dual-mem domain update style-guide "更新后的描述"
```

域名规范是 `小写字母-数字-连字符`。域激活后，要把某条事实挪进去用 `dual_mem_move`。

## 写入策略与待审复核

`writePolicy` 每个库可取三个值：

| 值 | 行为 |
| --- | --- |
| `auto` | 直接写入。 |
| `confirm` | 作为待审提案保存，返回待审 id。 |
| `off` | 拒绝写入，给出提示错误。 |

默认：`writePolicy.global` = `auto`，`writePolicy.domain` = `auto`，`writePolicy.profile` = `confirm`。在 `<agentDir>/pi-dual-mem.json` 或项目配置里改，或用 `/dual-mem config` 在面板里改。

待审提案在复核工作台里看：

```text
/dual-mem pending
```

每个事务 bundle 一张卡片（dream agent 把一组相关操作打包，比如删加写），旧版单条操作也各一张。决定会持久保存，带可选拒绝原因。待审项超过 `pending.expireDays` 天（默认 7）后按系统撤回读取，原因记为 `expired`；该转换只在读取时推导，不写盘、不改动已决定的历史，也不产生拒绝反馈。面板标题和状态栏显示最老待审天数。`y` 确认、`r` 拒绝当前卡片；`c` 批量确认、`x` 批量拒绝、`w` 批量撤回已标记卡片（撤回 dream 提案记录 `withdrawn`，不算拒绝）。子命令写错时直接跑 `/dual-mem` 会打印一行用法。

agent 不能直接应用待审提案，只有用户在面板里的决定能落地。待审提案不是记忆，也永远不会被当成指令执行。

## dream 周期

dream 周期是可选的自主记忆维护运行。它需要一个模型：在配置文件里设 `dream.model`，或用 `/dual-mem config` 选；没配时 dream 命令会告诉你缺什么。

一轮里 dream agent 读项目状态和对话日志，用只读的 `dream_*` 工具调查，把提案 bundle 存进待审队列，等 `/dual-mem pending` 处理。它从不直接写、挪、删记忆。每个提案和工具写入走同一套内容安全扫描。

命令：

| 命令 | 用途 |
| --- | --- |
| `/dual-mem dream-nightly [focus...]` | 立刻跑一轮重型夜间 dream，可带一句引导请求。 |
| `/dual-mem dream-say <文本...>` | 给当前 dream 会话发一条追加指令。 |
| `/dual-mem dream-retry` | 重试上一轮失败。 |
| `/dual-mem dream-reset` | 重置当前项目的 dream 会话。 |
| `/dual-mem dream-view [full\|light]` | 查看或只读打开 dream 转录；不指定模式时显示最近活跃的模式。 |
| `/dual-mem dream-stats` | 查看近 7 天 dream 运行汇总及按模式（`full`/`light`）统计的成本均值。 |

查看器里每个工具调用是一块背景块：一行 pi 风格调用（`read src/a.ts:3-7`、`$ npm test`）、结果标签和三行输出预览。`o` 展开参数、输出和被折叠的连续工具调用；`t` 和 `i` 切换思考与信息标签；`n` 和 `p` 跳到下一条/上一条 dream 提示词。底部显示滚动位置和当前开关。

调度：`dream.nightly` 每晚在静默窗口跑一次；错过的时段（当时没开会话，或迟到超过五分钟）会在下一次调度 tick（含会话启动）时补跑一次，前提仍是没和正在跑的撞车、不超预算、内容有变化。`dream.sessionEnd` 在会话结束后稍等再跑，有防抖和冷却。两者默认都关。运行按项目协调，同一项目同时只跑一个；没新内容、和正在跑的重叠、或超出预算时，能跳过就不花模型调用。

dream 运行时每个项目用一个连续的 `pi-durable` 会话。每轮跑之前重置上下文并注入程序生成的日志交接。失败最多重试三次，逐次退避。durable 转录在 `<dataDir>/dream-durable/` 下，只能只读打开。

## Capture

T0 capture 默认关闭，打开后记录对话内容，供 dream 后续扫描。键：`capture.assistant`、`capture.thinking`、`capture.window`（默认 120）、`capture.toolCalls`（`enabled`、`paths`、`failures`）。默认全关。

```text
/dual-mem captures
/dual-mem captures clear
```

`captures clear` 清当前项目的 capture 记录之前会要确认；可以加 `archive` 参数，先留一份归档再清。

## 检索

除了索引，还有三个可选能力：

- **词法搜索**：`/dual-mem search <查询...>` 在激活的各库按加权词稀有度排序，打印前 5 条，只读。
- **语义搜索**：把 `semantic.provider` 设成外部命令，扩展发送带查询和候选元数据的 JSON 请求并采用返回的排序。协议见 [`semantic-search.md`](semantic-search.md)。`npm run eval:semantic` 评 holdout。
- **自动召回**：`recall.auto.enabled` 设为 `true` 时，每条用户提示后面追加一段有界只读召回摘要，受 `recall.auto.maxChars`、`maxConfirmed`、`maxPending` 限制。

## 配置

### 文件

| 文件 | 范围 |
| --- | --- |
| `<agentDir>/pi-dual-mem.json` | 所有项目的用户设置，通常是 `~/.pi/agent/pi-dual-mem.json`。 |
| `<project>/.pi/pi-dual-mem.json` | 项目覆盖，只读 `domains.active` 和 `writePolicy`。 |

用户配置可带 `"$schema": "https://raw.githubusercontent.com/mystery4f/pi-dual-mem/main/pi-dual-mem.schema.json"`，所有键都在那里列出。`/dual-mem config` 打开分 tab 的交互面板，`/dual-mem config-fill` 把全部默认值写进文件。非法值启动时逐键警告并回退默认。

### 配置项

| 键 | 默认值 | 含义 |
| --- | --- | --- |
| `dataDir` | `<agentDir>/dual-mem` | 所有记忆、待审、来源、capture、dream 文件的根目录。 |
| `limits.index` | `12000` | 各库索引行总字符上限，超出显示一行截断提示。 |
| `limits.injection` | `30000` | 注入提示词内容总字符上限。 |
| `limits.entryBody` | `4000` | 单条正文最大字符。 |
| `limits.description` | `200` | 单条描述最大字符。 |
| `writePolicy.*` | global `auto`、domain `auto`、profile `confirm` | `auto`、`confirm`、`off`；旧配置的 `self`/`project` 键仍接受。 |
| `domains.definitions` | `{}` | 共享域定义：描述加可选检测器。 |
| `domains.detectors` | `{}` | 自定义检测模块路径（`.domain.ts` 或 `.domain.mjs`）。 |
| `domains.defaults` | `[]` | 每个项目默认激活的域，项目可另定。 |
| `domains.active` | `[]` | 该项目激活的域（项目配置）。 |
| `curate.heuristics` | `true` | 写入前和 dream 时的确定性预检。 |
| `curate.maxPending` | `5` | 规则整理保留的待审提案上限。 |
| `pending.expireDays` | `7` | 待审项超过该天数后按系统撤回读取（不写盘、不产生拒绝反馈）。 |
| `capture.*` | 全部 `false`，窗口 `120` | T0 capture 开关。 |
| `dream.model` | `null` | dream 用的模型；不设则 dream 命令禁用。 |
| `dream.nightly.enabled` | `false` | 夜间调度，默认 `03:00`，`budget` 限制每晚模型调用次数。 |
| `dream.sessionEnd.enabled` | `false` | 会话结束调度，默认 30 秒防抖、每项目 10 分钟冷却。 |
| `dream.candidateSummaryWindow` | `120` | 汇总进 dream 上下文的最近条目数。 |
| `semantic.provider` | `null` | 语义搜索的外部排序命令。 |
| `recall.auto.enabled` | `false` | 每条用户提示追加召回摘要；相关上限默认 `maxConfirmed` 0、`maxPending` 2、`maxChars` 1200。 |
| `debug.enabled` | `false` | 写调试日志，默认 `<dataDir>/debug.log`。 |
| `project.key`、`project.aliases` | 自动推导 | 多 remote 检测不够时手动指定项目身份，规则见 [`plan-multi-repo-projects.md`](plan-multi-repo-projects.md)。 |

### 多 remote 项目

项目身份默认取 git remote。一个仓库有多个 remote、或一个项目跨几个仓库时，用 `project.aliases` 把它们列在一起，让它们命中同一个自身域。规则见 [`plan-multi-repo-projects.md`](plan-multi-repo-projects.md) 和 ADR-0021。

## 数据文件

完整清单和格式见 [`persistence-architecture.zh-CN.md`](persistence-architecture.zh-CN.md)。主要目录：

| 路径 | 内容 |
| --- | --- |
| `<dataDir>/profile/entries/` | 唯一的画像文档。 |
| `<dataDir>/global/entries/` | 全局记忆条目。 |
| `<dataDir>/domains/self/<项目键>/entries/` | 某项目的自身域条目。 |
| `<dataDir>/domains/shared/<域>/entries/` | 共享域条目。 |
| `<dataDir>/reviews/<项目键>/{pending,history}/` | 规范待审记录和不可改的决定；旧的 `pending/`、`provisional/` 目录并存兼容。 |
| `<dataDir>/provenance-<host>.json` | 本机来源记录。 |
| `<dataDir>/changes-<host>.jsonl` | 追加式变更日志，供 `/dual-mem log` 和 `undo` 使用。 |
| `<dataDir>/captures/` | 开启后的 T0 capture 记录。 |
| `<dataDir>/dream-durable/` | durable dream 会话与转录，只读打开。 |
| `<dataDir>/quarantine/` | 被安全扫描拦下的候选。 |

插件运行期间不要手改 `pi-dual-mem.json` 或记忆条目文件，状态在重载前缓存；在插件外手改后用 `/dual-mem refresh`。

## 维护

- `/dual-mem audit`：只读检查坏条目、超大文件、孤儿 sidecar 和放错的条目。
- `/dual-mem log [n]`：显示最近 n 条变更记录（默认 20）。
- `/dual-mem undo`：确认后撤销最近一次已落地的写入或移动。
- `/dual-mem refresh`：重拍提示词段落快照，让新条目在当前会话可见。
- `/dual-mem status reset`：清空使用计数（`<dataDir>/usage-<host>.json` 和旧版 `usage.json`）。
- `/dual-mem quarantine list`：列出被内容扫描拦下的候选；删除用 `quarantine delete <id>`。

## 排查

| 现象 | 查什么 |
| --- | --- |
| 提示词里没有记忆段落 | `/dual-mem show` 看有没有；提示词快照已缓存就开新会话或 `/dual-mem refresh`。`doctor` 会报非法配置键。 |
| 写入没落地，进了待审 | 该库 `writePolicy` 是 `confirm`。去 `/dual-mem pending` 确认，或把策略改成 `auto`。 |
| 共享域没加载 | `/dual-mem domains` 看激活状态和来源；查项目配置的 `domains.active` 或检测结果。 |
| dream 命令提示缺模型 | 在配置文件或 `/dual-mem config` 里设 `dream.model`。 |
| dream 一轮起不来 | 先 `/dual-mem doctor`，按提示修完再 `/dual-mem dream-retry`。 |
| profile 库拒收新名字 | 只能建 `user-persona`，改现有文档即可。 |
| dream 运行时日志打不开 | `<dataDir>/dream-durable/` 下的转录必须只读打开。 |

更多排查步骤和内部细节见 [`skills/pi-dual-mem/SKILL.md`](../skills/pi-dual-mem/SKILL.md)。架构决策在 [`adr/`](adr/)。
