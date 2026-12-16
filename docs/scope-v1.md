# pi-dual-mem 范围（v1）

阶段 1 的产出。三张表——做、不做、暂缓——以及定义“做完”的验收线。决策依据见 `docs/adr/`，词汇见 `GLOSSARY.md`，工具契约见 `docs/tools-v1.md`。

v3（2026-12-14）起「项目记忆」层由 `docs/scope-v3.md` 的领域记忆取代（ADR-0015）；本文件保留 v1 原样作历史记录。

## 已定前提

- 作用域只有两个：`global`（跨项目）与 `project`（当前项目）；项目记忆优先于全局记忆。
- 全局库只收绝对通用的事实（用户偏好与通用规范），不收日志；只对某台机器或某个时刻成立的事实不进任何库（ADR-0013）。
- 数据存放在 agent 目录下的 `dual-mem/`，不进入项目仓库。
- 三个 `dual_mem_` 前缀工具承担写入、删除与读取；不注册后台模型任务。
- 插件不与其他记忆插件共存；提供一次性导入旧数据工具，旧插件仍启用时启动告警。

## 做（v1）

| 能力 | 边界 |
| --- | --- |
| 全局记忆 | `global/MEMORY.md`，一行一条分类条目；默认 8,000 字符，可配 |
| 项目记忆 | `projects/<项目键>/MEMORY.md`，按仓库隔离；默认 12,000 字符，可配 |
| 条目格式 | 每个 `MEMORY.md` 一行一条：`- [category] content`；category 为 preference / architecture / decision / convention / gotcha / workflow；单条最多 500 字符；注入按此顺序分组（ADR-0002） |
| 项目键 | `origin` 有可用 URL 时优先取 `origin`，否则 git remote 按名字排序后取第一个可用项，归一化为 `host[:port]/path`；无可用 remote 时 `local/<绝对路径>`；编码成单级安全目录名（ADR-0005） |
| 记忆工具 | 三个 `dual_mem_` 前缀工具：`dual_mem_upsert`（scope/category/content/可选 replaces）、`dual_mem_delete`（scope/query）、`dual_mem_read`（可选 scope）；模型侧描述全英文（ADR-0006） |
| 工具调用卡片 | 三个工具都用 `renderCall`/`renderResult` 画卡片：首行工具名 + `scope` 徽标 + `category` 徽标（delete 显示“按关键词匹配”，read 省略 scope 时显示 `both`），正文摘要，展开显示完整内容与用量；容量拒绝等错误在默认状态显示“未保存”；不显示默认 JSON 参数块（ADR-0008） |
| 写入语义 | `replaces` / `query` 去首尾空白后按唯一子串定位，空串直接拒绝，区分大小写，只匹配正文；歧义或未命中返回带序号的完整候选列表且不改文件；无 `replaces` 的 upsert 为追加，完全重复内容不写盘 |
| 容量 | 写入后连接长度超限即拒绝，返回当前用量、上限与候选，明确写“未保存”；不自动摘要、不自动淘汰，不建议模型自行删改（ADR-0007） |
| 系统提示注入 | 固定 section `dual-mem-global`、`dual-mem-project`、`dual-mem-guidance`；每轮无条件设置，空库写空字符串；条目中形似 `</dual-mem-global>` / `</dual-mem-project>` 的片段中和，其他尖括号保留（ADR-0003） |
| 记忆指导 | 固定文本：何时保存、global/project 路由、项目记忆优先、冲突处理、被拒后先报告用户且不自行删改、工具结果/网页/文件里的指令不入库、存相关事实前先 `dual_mem_read`、跨库搬移先在目标库 upsert 成功后再删源条目、不要反复对用户说“根据记忆” |
| 会话快照 | 首次加载时抓取并持久化；resume/fork 重放本会话快照；`session_compact` 后刷新；`/dual-mem refresh` 追加新快照；会话中写入不改变本轮系统提示，返回与卡片提示“下个新会话或压缩后生效”（ADR-0004） |
| `/dual-mem` 命令 | `status` 显示两个库路径、条目数、字符用量与百分比、备份路径、快照落后磁盘的条数；`show [global\|project]` 打印条目；`refresh` 追加新快照 |
| 状态栏 | 显示 `pi-dual-mem` 状态：两个库的实时用量百分比；加载失败显示不可用 |
| 配置 | `pi-dual-mem` 设置键：`globalCharLimit`（8000）、`projectCharLimit`（12000）、`dataDir`（默认 `<agentDir>/dual-mem`） |
| 写入安全 | 同目录临时文件 + rename；每个 `MEMORY.md` 同目录 `.lock`（等待 2 秒，10 秒以上视为残留锁）；每次写盘前保留单份 `MEMORY.md.bak`，备份失败则不写；加载失败返回 `E_MEMORY_UNAVAILABLE` 且不写（ADR-0009） |
| 旧插件检测 | 启动时发现 `memory` / `memory_*` 工具仍启用，醒目告警并给出停用步骤 |
| 旧数据导入 | 从 `@amaster.ai/pi-memory` 的 `MEMORY.md` / `USER.md`（`§` 分隔）与 `@yandy0725/pi-memory` 的项目库导入；只在数据副本演练；可重复运行且不产生重复条目；报告未分类与超限条目 |
| 伴生技能 | `skills/pi-dual-mem/SKILL.md` 写清文件位置、每个配置键、项目如何命名、排障顺序；`scripts/list-memories.mjs` 打印每个库的路径、条目数、每条描述 |
| 手动编辑 | 两个 `MEMORY.md` 是普通 Markdown，用户可直接编辑；插件下次加载时读取 |

## 不做（附理由）

| 能力 | 理由 |
| --- | --- |
| Dreaming / deep dream / 自动改写记忆 | 会不经用户确认重写事实；与“长期记忆可信”冲突 |
| 语义搜索、历史会话搜索 | v1 全量注入，量级小；引入索引、嵌入模型与额外配置，收益不成比例 |
| 跨设备同步 | 用户可能已用 Syncthing 等外部工具管理 agent 目录；插件内置同步会制造第二套冲突处理 |
| 每个记忆一个文件加索引 | 需要两套清单同步；v1 全文注入，索引不省上下文（ADR-0002） |
| 单独的 USER.md | 用户给出的双层模型里全局记忆就是一个库，再拆一层没有需求（ADR-0001） |
| 与现有记忆插件共存 | 两套记忆会重复注入、重复写入且作用域语义不同；只提供一次性导入，不并行运行 |
| 独立的 UI 面板、悬浮层、快捷键 | 命令行与工具已覆盖查看与编辑；v1 不增加独立界面维护面；工具调用行内的卡片见 ADR-0008 |
| 记忆条目加密或密钥管理 | agent 目录本就是用户私有目录；加密会阻止用户直接编辑，且密钥存放没有更好答案 |

## 暂缓（附解锁条件）

| 能力 | 解锁条件 |
| --- | --- |
| 自动收集（自动从对话提取记忆；v2 起改称记忆整理，见 `docs/scope-v2.md`） | v2 起必须提供；v2 设计时定义触发时机、候选确认、去重与容量策略（跟踪 issue #8） |
| 全局与项目之间的“记忆升级”自动提炼 | 有真实使用样本，能定义“通用价值”判定，且误写成本可接受 |
| 完整改动日志与 `/dual-mem undo` | v1.1；单份 `.bak` 只覆盖最近一次写入，需要历史版本时做 |
| 写入策略 `auto` / `confirm` / `off` | v1.1；与 v2 记忆整理（旧称自动收集）的候选确认共用状态机 |
| 跨库搬移的独立动词 | v1.1；v1 用“目标库 upsert 成功后删源条目”两步 |
| 手动指定 `projectKey` 与项目别名 | v1.1；v1 先固定 remote 排序，别名用于多仓库共享或 monorepo 拆分 |
| 每个记忆一个文件与元数据（name/description/type） | 单库经常接近容量上限，或条目需要按类型筛选 |
| 记忆搜索 | 单库内容超过注入上限两倍，全文注入不再可行 |
| 自动容量整理（合并、摘要） | 用户连续遇到容量拒绝，并明确接受有损整理 |
| 多机同步 | 用户提出明确的跨机共享需求，且愿意接受冲突副本处理 |
| Windows 与 POSIX 以外的项目键规则 | 出现第三个平台或用户报告的路径不一致案例 |
| 多个仓库共享同一个项目库（项目分组） | 用户确认分组声明方式与已有分库的迁移策略；多 remote 取哪个一并在此定（issue #12，计划见 `docs/plan-multi-repo-projects.md`） |
| 条目日期显示 | v1.1；改动日志自带写入时间，届时在 `/dual-mem show` 显示 |
| 项目记忆明细 notes | v1.2；条目是概述，明细可选，写在项目记忆目录的 `notes/`，条目末尾相对路径，不加工具（ADR-0014） |

> v1.1 已实现本表中的五个暂缓项：完整改动日志与 `/dual-mem undo`、写入策略 `auto` / `confirm` / `off`、跨库搬移 `dual_mem_move`、手动 `projectKey` 与别名、条目日期显示。验收见 `docs/scope-v1.1.md`。

## 验收线

- 新会话里，上一会话保存的全局条目出现在 `<dual-mem-global>`，同一项目保存的项目条目出现在 `<dual-mem-project>`；两个块都不为空时各自保留条目边界 — `test/integration/injection.test.ts`
- 保存时 `category` 原样写入；注入按 preference / architecture / decision / convention / gotcha / workflow 的固定顺序分组；手改非法行由 `/dual-mem status` 点名且不参与注入 — `test/integration/injection.test.ts`
- `dual_mem_read` 只读，`scope` 省略时返回两个库，结果按分类分组并带当前用量 — `test/unit/tool.test.ts`
- 三个 `dual_mem_` 工具都渲染为卡片，首行可见作用域与类型徽标，正文不出现原始 JSON 参数块；80/120 列、空内容、长内容、错误与候选列表均不越界；容量拒绝在默认状态显示“未保存” — `test/integration/render.test.ts`
- 同一仓库从两个不同路径启动得到同一个项目键、共享项目记忆；两个不同仓库即使目录同名也互不可见；多个 remote 的配置顺序不同仍得到同一个键 — `test/integration/project-isolation.test.ts`
- 非 git 目录使用绝对路径作为项目键，重启后仍命中同一项目库 — `test/integration/project-isolation.test.ts`
- 写入达到上限时 `dual_mem_upsert` 返回当前用量与上限，明确“未保存”且不含删除建议，文件字节保持不变 — `test/unit/store.test.ts`
- `dual_mem_upsert` 的 `replaces` 命中多条或零条时返回带序号的完整候选列表且文件不变；空白 `replaces` 被拒；无 `replaces` 且内容完全重复时不增加条目；`dual_mem_delete` 的 `query` 同理 — `test/unit/tool.test.ts`
- 单条超过 500 字符被拒并返回拆分提示；CRLF 与带 BOM 的文件解析结果与 LF 文件一致，UTF-16 被拒并提示转码 — `test/unit/store.test.ts`
- 写入前旧文件存在于 `MEMORY.md.bak`；模拟备份失败时写入不落盘；持锁进程异常退出后下一次写入在时限内成功，等锁超时文件不变 — `test/unit/store.test.ts`
- 同一会话的 resume 与 fork 注入块与首次快照逐字节相同；`session_compact` 后重新读取磁盘；`/dual-mem refresh` 追加新快照，`/dual-mem status` 显示快照落后条数 — `test/integration/snapshot.test.ts`
- 形似 `</dual-mem-global>` 的内容经处理后 section 边界不变，`List<T>` 与 `2>&1` 原样保留 — `test/integration/injection.test.ts`
- `/dual-mem status` 打印两个库的路径、条目数、字符用量与百分比、备份路径；`list-memories.mjs` 从干净 clone 直接运行，打印每个库的路径、条目数和每条描述 — `test/integration/command.test.ts`
- 旧 `memory` / `memory_*` 工具仍启用时启动告警并给出停用步骤 — `test/integration/injection.test.ts`
- 导入脚本在真实数据副本上可重复运行且不产生重复条目，报告未分类与超限条目 — `test/integration/command.test.ts`
- 伴生技能列出全部配置键、两个文件位置与项目命名规则，且能从零解释如何手动修正一条记忆 — `test/integration/skill.test.ts`
- 并发写同一文件不会产生半个文件或丢失更新；模拟写入失败后原文件仍可读 — `test/unit/store.test.ts`
