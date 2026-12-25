# pi-dual-mem

[English](README.md) | 简体中文

`pi-dual-mem` 是 Pi 的长期记忆扩展，分为三层：profile 库保存与模型对话的人的特征，全局库保存通用事实，领域库保存项目专属和跨项目共享的知识。每条记忆是普通 Markdown 文件；插件只注入紧凑索引，正文按需读取，并在正文旁边维护来源、使用计数、变更历史和可选的 dream 候选。

## 文档索引

本页优先索引当前可用的中文文档；仅英文的参考文档单独列在下方。

| 文档 | 语言 | 内容 |
| --- | --- | --- |
| [`docs/scope-v3.md`](docs/scope-v3.md) | 中文 | 当前 v3 范围：领域记忆、存储规则、验收线和交付切片。 |
| [`docs/tools-v1.md`](docs/tools-v1.md) | 中文 | `dual_mem_*` 工具契约、写入行为、卡片和条目格式。 |
| [`docs/persistence-architecture.zh-CN.md`](docs/persistence-architecture.zh-CN.md) | 中文 | 插件读取或写入的每个文件和目录：配置、条目、旁路状态、会话状态、capture 和 dream 数据；英文版见 [`docs/persistence-architecture.md`](docs/persistence-architecture.md)。 |
| [`GLOSSARY.md`](GLOSSARY.md) | 中文 | 设计文档使用的领域术语。 |
| [`docs/plan-multi-repo-projects.md`](docs/plan-multi-repo-projects.md) | 中文 | 多 remote 克隆与多仓库项目的项目身份（ADR-0021）。 |
| [`docs/eval-curation.md`](docs/eval-curation.md) | 中文 | 确定性记忆整理评估、holdout 和回放夹具。 |
| [`docs/eval-replay.zh-CN.md`](docs/eval-replay.zh-CN.md) | 中文 | 记忆回放效果评估、冻结快照、任务夹具和报告隔离。 |
| [`docs/review-v1.md`](docs/review-v1.md) | 中文 | v1 设计评审。 |
| [`docs/review-response.md`](docs/review-response.md) | 中文 | v1 评审处理清单。 |
| [`docs/scope-v1.md`](docs/scope-v1.md)、[`docs/scope-v1.1.md`](docs/scope-v1.1.md)、[`docs/scope-v1.2.md`](docs/scope-v1.2.md)、[`docs/scope-v2.md`](docs/scope-v2.md) | 中文 | 历史范围文档；当前行为以 v3 为准。 |

仅英文参考：

| 文档 | 内容 |
| --- | --- |
| [`docs/adr/`](docs/adr/) | 架构决策记录，ADR-0001 至 ADR-0070。 |
| [`docs/semantic-search.md`](docs/semantic-search.md) | 可选语义检索的 provider、排序和隐私说明。 |
| [`docs/eval-semantic.md`](docs/eval-semantic.md) | 语义检索 holdout 评估及局限。 |
| [`docs/handoff-2026-12-17.md`](docs/handoff-2026-12-17.md) | dream 周期和 UI 后续工作的交接。 |
| [`docs/agents/`](docs/agents/) | 领域文档、GitHub issue tracker 和 triage 标签的仓库约定。 |

## 功能概览

- **Profile 库**：保存用户是谁、希望事情怎么做（偏好、习惯、工作方式、好恶、对工作方式的要求、语言与阅读限制、希望被怎样对待），首次出现即收录（ADR-0068）。该库只保存一份名为 `user-persona` 的用户画像文档（ADR-0070），含五个基于证据的章节（核心定位与关注领域、思维与工作方式、沟通与表达风格、优势/盲区与潜在摩擦点、给 Agent 的协作指南），由 agent 用用户阅读的语言渲染；注入段每章显示一行摘要，并给出 `dual_mem_read` 读取全文的提示。直接 upsert profile 必须使用该固定名称（其他名称会被拒绝）；来自实时会话或 dream bundle 的画像文档写入直接生效、不进待审复核，除非 `writePolicy.profile` 为 `off`；删除与移出仍允许。
- **全局库**：保存任何项目、任何机器上都成立的事实。
- **自身域**：每个项目自动激活的专属记忆库。
- **共享域**：按名字复用的库，例如 `pi-plugin`（开发 pi 扩展与插件：扩展 API、工具与卡片渲染、设置键与包布局坑）、`git`（git 工作流与仓库约定：分支、提交与 PR 卫生、发布习惯）、`java`（Java 项目中的代码约定、构建工具与坑）、`typescript`（TypeScript 项目中的代码约定、模式与坑）；可显式声明，也可由内置识别器自动激活。内置域会在 Active domains 索引里显示这些说明；同名用户定义会覆盖它。
- **只注入索引**：进入提示词的只有条目名、描述、分类和使用信息；正文按需读取。
- **写入安全**：可配置 `writePolicy`（`auto`、`confirm`、`off`）、带可选拒绝原因的待确认写入、配置备份、变更日志和撤销。
- **自动召回（默认关闭）**：开启后每个用户提示可追加一段有界只读的当前项目待审提案；只有把 `recall.auto.maxConfirmed` 设为大于 0（默认 0）才会附带已匹配的已确认条目，因为常驻索引已经包含已确认条目。召回成功时在会话记录显示一张仅界面可见的召回卡片（不发给模型），不写记忆文件、不改系统提示词。
- **信任与审计**：来源标签、注入/读取/列表计数，以及被隔离的不安全候选。
- **可选检索与 dreaming**：通过外部命令实现本地语义检索；dream 周期由配置模型用只读 `dream_*` 工具调查并整理已有记忆（合并重复、重写、删除），通过 `dream_propose_*`、`dream_validate_proposal`、`dream_withdraw_proposal`、`dream_finish_dream` 只暂存待确认的提案 bundle，不直接写入记忆或配置；同时兼容旧的严格候选 JSON。可选的夜间调度和会话结束调度会在会话打开时由项目协调者 leader 运行同一周期。最近的用户/策略拒绝仅以脱敏摘要（不含被拒全文）注入 dream 提示词和 `dream_list_candidates`，提醒后续提案不要重复。最近拒绝原因还会以 `<rejection-feedback>` 数据块进入 dream prompt（最多 10 条、1,200 字符）。

## 安装

通过 Pi 的包管理器安装：

```bash
pi install git:github.com/mystery4f/pi-dual-mem
```

如果 npm registry 中已发布该包，也可以用 `pi install npm:pi-dual-mem`。包的 `package.json` 在 `pi.extensions` 和 `pi.skills` 下声明了扩展与技能目录。

要求：Node.js `>=22.19.0`，以及 `peerDependencies` 中声明的 Pi 版本（`@earendil-works/pi-coding-agent`、`@earendil-works/pi-tui` `^1.9.0`）。除 peer 包外没有运行时依赖。

## 命令与工具

扩展注册 `dual_mem_*` 工具（`dual_mem_upsert`、`dual_mem_read`、`dual_mem_list_memories`、`dual_mem_list_pending`、`dual_mem_move`、`dual_mem_delete`、`dual_mem_create_domain`、`dual_mem_update_domain`、`dual_mem_list_domains`；`dual_mem_list_pending` 只读列出待审提案的完整操作明细，不会批准它们）和 `/dual-mem` 命令。常用子命令包括 `status`、`show`、`audit`、`doctor`、`search`、`log`、`undo`、`domains`、`pending`、`memory`、`domain new`、`config-fill`、`dream-run`、`dream-retry`、`dream-view`、`feedback`、`quarantine` 和 `refresh`。`/dual-mem doctor` 运行只读健康检查，覆盖配置/schema/model 警告、条目与旁车完整性、变更日志、待审复核/事务日志/bundle、dream 协调器/计划/检查点状态，以及 capture 可读性与积压，输出有界的 OK/WARN/FAIL 发现，附受影响路径与下一步命令；不修改任何文件，也不调用模型/provider。`/dual-mem search <查询...>` 与 `dual_mem_list_memories` 共用同一套只读词法搜索，范围覆盖 profile 库、global 库、当前会话激活的共享域和当前项目的 self 域，输出最多 5 条按相关度排序的命中，附命中字段与有界片段；不写任何文件（不建目录、不改配置、不写用量/调试日志、不迁移、不建锁），不调用模型或语义 provider，数据目录缺失或不可读时 fail closed 返回可操作错误。`/dual-mem captures` 只读展示当前项目有界的 capture 摘要：active/archive 条数、当前窗口、窗口外积压与最近 20 条 active 记录，附脱敏摘要；即使启用 debug 也不写任何文件，不调用模型/provider，数据缺失、损坏或不可读时 fail closed 返回可操作错误。`/dual-mem captures clear [archive]` 在交互确认后只删除经过验证的 active capture JSON 记录（显式传入 `archive` 时也删除归档记录）；非交互、取消、锁忙或路径非法时不删除任何内容，清理期间持有项目 dream 锁，跳过并报告非 JSON/无效/其他项目/符号链接文件，保留其他文件与记忆库。`/dual-mem memory` 打开编辑器插槽面板，每个已加载库（profile → global → 激活共享域（按激活顺序）→ 自身域）占一个 tab 页，tab 栏显示全部库及其条目数；Tab/Shift+Tab、←/→ 或点击切换 tab，↑/↓ 或 j/k 在当前 tab 内移动，Enter 查看条目的元数据与正文，d 后在面板内按 y 确认即直接删除并刷新快照（与 `/dual-mem undo` 一样不走 `writePolicy`）。`/dual-mem pending` 打开纵向卡片复核工作台（ReviewItem v2）：每个事务 bundle 一张卡片，旧单条待确认写入渲染为单操作卡片；首屏显示领域、目标库、动作、diff、证据与风险，可展开查看完整详情，确认/拒绝始终以整个 bundle 为单位，支持可选拒绝原因码与说明、stale/invalid/quarantine/conflict/rollback 状态徽章、实时刷新、60/80/120 列宽度降级、pi 主题语义色与文字+颜色双编码，以及键盘/鼠标滚动。


`/dual-mem dream-run` 接受可选尾随文本作为一次性本轮请求（子命令后的全部文本用空格连接并去除首尾空白，最多 500 字符）。纯空白等同于无请求；超过上限会提示限制且不启动运行。请求仅作为本轮操作员方向，以 `<round-request>` 块放在 `<memory-data>` 之外（绝不作为证据，也不覆盖准入规则、数据边界或安全扫描），报告须说明如何回应请求。请求会随排队的手动重跑传递并存入 durable journal；存在时下一次 handoff 包含 `Last run request: <text>`。`/dual-mem dream-retry` 不复用请求。

`/dual-mem dream-say <text...>` 向当前项目正在运行的 dream 轮次追加一条消息（与 `dream-run` 相同的 500 字符上限和保留标签拒绝；纯空白只显示用法）。若本会话有正在运行的 dream，就把文本作为运行中的 `<round-request>` 注入；若本会话没有运行但项目状态指向另一个心跳新鲜的会话，则只提示而不提交任何内容；其余情况与 `dream-run <text>` 完全一致（包括 follower 排队）。已注入的 steer 记录在 journal 中（`Last run steers: <n>`）；到达太晚的 steer 存为 `pendingRequest`，由下一轮消费。
dream 运行使用内部 `dream_*` 工具扩展：只读调查工具（`dream_list_domains`、`dream_project_context`、`dream_search_memories`、`dream_read_memory`、`dream_search_captures`、`dream_read_capture`、`dream_list_candidates`、`dream_find_duplicates`、`dream_memory_stats`、`dream_search_docs`、`dream_read_doc`）以及只写待确认提案的工具（`dream_propose_upsert`、`dream_propose_delete`、`dream_propose_merge`、`dream_propose_move`、`dream_propose_create_domain`、`dream_propose_update_domain`、`dream_validate_proposal`、`dream_withdraw_proposal`、`dream_finish_dream`）。dream 提示词包含确定性近似重复发现，以及合并、重写、删除已有条目的整理规则（与新增条目的准入规则并列）；新增条目须通过新会话准入测试（写入长久规则或事实，字段内不放日期、会话叙事或记录标签，出处只进 `reason`，日志与笔记归 llm-wiki），确定性准入校验会在暂存前以 `E_INVALID` 拒绝不合规提案，已暂存的 pending bundle 仍可确认。相关操作合并为一个事务 bundle；`dream_finish_dream` 记录报告并且只写入待确认 bundle，用户确认始终是唯一的应用路径。`dream_withdraw_proposal` 可在 finish 前整包撤销一个暂存 bundle，或按 id 撤回上一轮的持久 pending bundle，记为 `withdrawn`（整包、区别于用户拒绝与策略拒绝，绝不进入拒绝指纹）。仓库文档或 LLM wiki 已记录的事实不得创建为记忆：dream 暂存、校验、finish 与直接 upsert 都会按项目文档中匹配的路径与行拒绝重复内容，已存在的 pending bundle 仍可确认；dream 读不到 LLM wiki 正文，工具捕获只有名称、结果与路径。

durable dream 运行时会对模型调用（provider）阶段失败以及模型输出校验失败（旧格式 JSON 无效或响应格式错误）自动重试，总共最多 3 次尝试，中间退避 1 秒和 3 秒且可被取消；每次重试前会重置会话和本次 dream 工具状态，只有最终失败才写失败日志、报告和失败进度。上下文窗口错误、取消、锁和所有权错误不重试。`/dual-mem dream-retry` 复用 `/dual-mem dream-run` 的排队和协调器路径，仅当当前项目 journal 最近一次运行结果为失败时启动并传入上次错误，否则提示改用 `/dual-mem dream-run`。

`dual_mem_*` 工具契约见 [`docs/tools-v1.md`](docs/tools-v1.md)；`dream_*` 工具以及每个命令和工具实际触碰的文件见 [`docs/persistence-architecture.zh-CN.md`](docs/persistence-architecture.zh-CN.md)。

## 开发

```bash
npm install
npm run check          # TypeScript
npm run lint           # Biome
npm run check:english  # 源码/技能/脚本的英文检查
npm run check:docs     # 文档链接检查
npm run check:commands # 已移除命令的残留引用检查
npm test               # 单元与集成测试
npm run verify         # pre-commit hook 和 CI 使用的完整门禁
```

可选探针和评估：

```bash
npm run probe:load
npm run probe:wire
npm run probe:scan
npm run eval:curation
npm run eval:semantic
npm run eval:replay
npm run eval:injection
```

## 仓库结构

| 路径 | 用途 |
| --- | --- |
| `src/` | 扩展入口、工具、命令、存储、整理和 dream 管线。 |
| `skills/` | 随包发布的 Pi 技能。 |
| `scripts/` | 探针、评估、迁移和仓库检查脚本。 |
| `docs/` | 范围、契约、ADR、评估、评审和交接文档。 |
| `eval/` | 确定性评估夹具和回放数据。 |
| `tests/` | 单元与集成测试。 |
| `pi-dual-mem.schema.json` | 用户配置和项目配置的 JSON Schema。 |

## 许可

MIT，见 [`LICENSE`](LICENSE)。
