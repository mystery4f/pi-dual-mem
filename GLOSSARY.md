# GLOSSARY

pi-dual-mem 的领域词汇。一个概念一个词；`_避免_` 行列出不要再用的说法。

## 记忆条目（memory entry）

一条可长期保存的事实或约定，是记忆库的最小写入单位。一条一个 `entries/<slug>.md` 文件：frontmatter 写 `name`（唯一定位键）、可选 `description`、`type` 与日期，正文最多 4,000 字符；注入只发索引行，正文按需读（ADR-0016）。
_避免_: 记忆项、memory item、记录。

## 记忆列表（memory list）

`dual_mem_list_memories` 返回的只读清单：按 `## global → ## domains/shared → ## domains/self` 分组，每条一行 `- [type] name — description · created ... · updated ... · file ...`（`updated` 同 `created` 时省略；无效文件列为 `! invalid ...`；每库头部带 index 用量），支持 scope/domain/category、相关性排序的 query（拉丁词与中文二元组，IDF 加权名称/描述/正文，带命中字段与正文片段）、sort、limit/offset 与 includeBody；卡片默认直接列出同一份紧凑清单，不含正文，除非 `includeBody`；有筛选时计数写 `matched of total`，过滤零命中标 `(no matches)`，空库标 `(empty)`。

_避免_: 记忆目录、memory table、entries dump.

## 记忆分类（category）

条目的类型标签，只允许六个值：`preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow`。分类写在条目 frontmatter 的 `type` 字段里，索引与注入按这个固定顺序分组。

_避免_: 类型、type、标签。

## 全局记忆（global memory）

只收绝对通用内容的记忆库：用户画像、偏好与通用规范，在任何项目、任何机器、任何时候都成立；不收日志（带日期的事件、提交、测量值、单机状态）。存储在 `global/entries/`，只发索引。

_避免_: 用户记忆、user memory、通用库。

## 人物画像（profile memory）

独立的全局记忆库，保存与模型聊天的人的习惯、偏好与长期要求：一个用户只有一份，不分项目与领域，不参与域激活，也不能按域拆分。存储在 `profile/entries/`，条目沿用其余分类，注入为独立的 `dual-mem-profile` section（排在 global 之前），容量单独计算，不占全局库预算。写入策略由 `writePolicy.profile` 控制，默认 `confirm`。做梦周期也会读取它并通过待确认提案修改；宿主 agent 与做梦 agent 共用同一份内置描述（ADR-0063）。

_避免_: 用户画像分类、user-profile、global-人物画像。

## 领域记忆（domain memory）

按领域组织、可跨项目复用的记忆库（条目文件 + 派生索引）。不是「仓库的记忆」，而是「一类工作的记忆」：一个项目同时读到自身域与多个共享域，一个共享域可被多个项目激活。取代旧词「项目记忆」。

_避免_: 项目记忆、仓库记忆、repo memory。

## 自身域（self domain）

领域记忆的一种，身份取自项目键，只有当前项目读到。保存这个仓库特有的技术栈、目录结构、接口约定、已知坑与阶段决策。存储在 `domains/self/<项目键>/entries/`，永远处于激活状态。

_避免_: 项目记忆、项目库、本地域、project domain。

## 共享域（shared domain）

领域记忆的一种，按名字定义、由项目显式激活（内置域按仓库特征自动激活），保存跨项目通用的领域知识（如 pi 插件开发约定、git 操作坑）。定义在用户级设置，激活在项目设置里；一个共享域只有一份内容（`domains/shared/<域名>/entries/`），所有激活它的项目读到同一份索引。

_避免_: 全局域、公共库、共享项目记忆。

## 域定义（domain definition）

用户级设置 `domains.definitions` 里的一条：域名加一句说明。说明会进 `dual-mem-domains` 开头的 Active domains 索引，模型据此选择写入哪个域；没有定义、也没有检测器说明的域名不能激活。

_避免_: 领域声明、domain config、域注册。

## 内置域（built-in domain）

定义随插件发布的共享域，不写进 `domains.definitions`，由识别规则自动激活；每个内置域自带一句英文说明，并显示在 Active domains 索引里，用户同名 `domains.definitions` 或检测器说明可覆盖它。现有四个：`pi-plugin` — Generic pi extension and plugin development only: extension API, tool and card rendering, settings keys and package layout gotchas; never facts about one specific plugin's product（仓库根 `package.json` 的 `pi` 清单声明资源字段，或 cwd 位于 pi home `<home>/.pi`）、`git` — Git workflows and repository conventions: branching, commit and PR hygiene, release practices（cwd 位于带 `.git` 的仓库内）、`java` — Java code conventions, build tools and pitfalls in Java projects（仓库根有 `pom.xml` 或 Gradle 构建文件）、`typescript` — TypeScript code conventions, patterns and pitfalls in TypeScript projects（仓库根有 `tsconfig.json` 或依赖 `typescript`）；同名用户定义覆盖内置定义（ADR-0018、ADR-0053）。

_避免_: 默认域、系统域、内置库。

## 域识别器（domain detector）

用户提供的共享域自动识别：配置 `domains.detectors` 的零代码规则（`os` / `hostname`，字段间 AND、数组内 OR），或 `<agentDir>/dual-mem/domain-detectors/*.domain.ts` 默认导出的 `{ name, description, detect(): boolean }`。检测器只返回布尔值，不接收上下文；插件按显式列表 → 内置域 → 配置规则 → 文件检测器顺序激活并去重，状态显示 `(auto: …)`；用户 `domains.definitions` 的说明优先于检测器 `description`。

_避免_: 自动域、auto domain、detector 插件、域脚本。

## 域激活（domain activation）

决定某个项目注入哪些共享域的列表：项目设置 `domains.active`；项目里没有这个键时用用户级默认 `domains.defaults`，项目列表存在则整份替换默认。顺序即索引顺序；自身域永远激活，不写进列表；内置域按识别规则自动激活，追加在列表末尾。

_避免_: 挂载、订阅、enabled domains。

## 项目记忆（project memory）

已废弃，v3 起由领域记忆取代：原先的项目库改称自身域，跨项目通用的部分提升为共享域。

## 记忆明细（memory detail，已废除）

已废除（2026-12-14，ADR-0016）：原「域记忆条目引用的 `notes/` 明细文件」。明细空间由条目正文（≤4,000 字符）承担；写不下的事实进仓库文档，不进记忆。

_避免_: 笔记、附件、memory annex。

## 作用域（scope）

记忆条目所属的层级：`profile`（人物画像库）、`global`（全局库）与 `domain`（领域记忆，再分自身域与共享域）。工具里的 `domain` 参数可再指定共享域名，省略即自身域。旧值 `project` 已废弃：工具收到时给教学式错误，提示改用 `self`。

_避免_: 层级、level、target。

## 项目键（project key）

项目的稳定身份。`origin` 有可用 URL 时取其归一化结果，否则取按名字排序后第一个可用的 git remote，归一化为 `host/path`；没有可用 remote 时取项目根的绝对路径，前缀 `local/`。项目键编码成单级目录名后落在磁盘上。

_避免_: 项目名、仓库名、project id。
## 项目分组（project group）

多仓库共享记忆的诉求由领域记忆覆盖（2026-12-14）：同一手写 `project.key` 落进同一自身域，或激活同一共享域；不再单独设计分组声明，见 `docs/plan-multi-repo-projects.md`。

_避免_: 多仓库项目、共享项目、workspace、monorepo（那只是分组的一种形态）。

## 记忆存储（memory store）

一个作用域（全局库或某个域）对应的 `entries/` 条目文件目录加它在内存中的索引。存储只负责读写、预算校验与索引派生，不负责注入。

_避免_: 数据库、database、缓存。

## 记忆快照（memory snapshot）

会话第一次进入时从全局库与各激活域派生出索引文本，按会话冻结并持久化。同一会话的 resume、fork 与普通轮次都复用它；只有新会话或压缩后才重新生成。写入条目不改变当前快照（缓存不受影响）。

_避免_: 注入缓存、prompt cache、快照缓存。

## 注入（injection）

把记忆快照（索引文本）放进系统提示的固定 section：`dual-mem-profile`、`dual-mem-global`、`dual-mem-domains`。指导文本放在 `dual-mem-guidance`。注入只改 `systemPromptOptions.sections`，不整体替换系统提示。

_避免_: 拼提示、prompt 拼接、塞上下文。

## 记忆指导（memory guidance）

插件随系统提示注入的一段固定规则，说明什么时候保存、保存到哪个作用域、冲突时自身域优先、设计决策该进仓库文档而不是记忆，以及不要主动向用户汇报“根据记忆”。

_避免_: 记忆提示词、guidance 文案、规则块。

## 记忆整理（memory curation）

v2 起要提供的能力：插件在对话过程中自己找出值得长期保存的内容，形成候选条目，不依赖模型显式调用 `dual_mem_upsert`。候选只进待确认队列（带来源 `heuristic` 与触发它的用户原句 `evidence`），确认后才按普通条目写入落到目标库：全局库（`global/entries/<slug>.md`）、自身域（`domains/self/<编码后的项目键>/entries/<slug>.md`）或共享域（`domains/shared/<域名>/entries/<slug>.md`）。注入只发索引行，快照仍按会话冻结。范围与完整规则见 `docs/scope-v2.md`。

设置键都写在用户级 `<agentDir>/pi-dual-mem.json` 的 `curate` 对象中（嵌套对象；项目级 `.pi/pi-dual-mem.json` 只允许 `domains` / `writePolicy`，不能设置这些键）：

- `curate.heuristics`（布尔）：规则整理开关，零模型调用。
- `curate.maxPending`（正整数）：待确认队列的候选上限。

非法值启动时告警并回退默认。排查顺序：先 `/dual-mem status` 看待确认条目、来源与容量，并读启动告警；再查 `<agentDir>/pi-dual-mem.json` 的 `curate` 组（项目配置不能覆盖）；然后 `/dual-mem log [n]` 看已确认写入；候选不出现时检查原句是否用户亲口说、是否含线索词、是否命中密钥规则或去重；确认后的索引变化要新会话、压缩或 `/dual-mem refresh` 才进注入。

_避免_: 自动收集、auto-collection、自动记忆、后台记忆提取、自动学习。

## 工具调用捕获（tool call capture）

T0 捕获中一类受 `capture.toolCalls` 控制的可选工具观察：成功时只记录显式路径，失败时记录短错误摘要（路径仍受 `paths` 子开关控制），不保存命令、其他参数或完整结果。它属于工具观察，不属于用户原话，不参与会话结束触发判断。

_避免_: 工具监控、tool logging、自动操作记录。

## 工具卡片（tool card）

`dual_mem_` 工具在对话里的行内呈现，不是独立面板。卡片首行固定展示工具名、`scope` 徽标与 `category` 徽标；默认显示摘要，展开后显示完整内容与用量（ADR-0008）。

_避免_: 工具 UI、面板、悬浮层、原始 JSON 参数块。

## 编辑器上方 widget（aboveEditor widget）

Pi TUI 中挂在输入框上方的常驻小部件，用 `ctx.ui.setWidget(id, lines, { placement: "aboveEditor" })` 注册；本插件用它显示 `mem G/S/D` 用量与激活域（默认折叠显示各库条目数与 `domains <域数量>`，id 为 `pi-dual-mem-status`），不属于底部 footer 或 statusbar。

_避免_: 状态栏、statusbar、顶部状态条。

## 改动日志（change log）

`dataDir` 根目录下只追加的 `changes.jsonl`，逐条记录成功写入的 scope、操作、旧内容与新内容；`/dual-mem undo` 通过它反向执行，但不会删除或改写已有记录（ADR-0010）。

_避免_: 历史文件、audit log、操作记录。

## 写入策略（write policy）

按作用域（全局 / 人物画像 / 领域）控制写入是否立即落盘的配置，取 `auto`、`confirm`、`off`；`confirm` 产生只在本进程有效的待确认 id，`/dual-mem pending` 中确认后才真正写入（ADR-0010）。

_避免_: 写入模式、审批开关、write mode。

## 待确认写入（pending write）

`confirm` 策略下暂存在内存里的写入请求，带一个短 id；重启或换会话后失效，不写入磁盘。

_避免_: 草稿、队列、暂存区。


## 待确认审核（pending review）

面对一批待确认变更（待确认写入、临时候选、提案 bundle）的统一入口：列出、汇总、对账、确认与拒绝都走同一种条目形状、按 id 操作；锁、动作前先对账与过期待确认的报错由它统一处理。

_避免_: 待确认队列、审核面板、确认弹窗。

## 跨库搬移（move）

用 `dual_mem_move` 把一条记忆从源作用域搬到目标作用域：先写目标，成功后再删源，源删除失败时回滚目标（ADR-0010）。

_避免_: 复制、同步、迁移。

## 做梦周期（dream cycle）

可选的记忆整理流程：模型先用只读工具调查本项目的捕获、记忆与候选，再产出运行报告和只经确认队列落地的提案；做梦本身不直接写记忆、不改配置，用户确认后才进正式记忆库（ADR-0026、ADR-0029、ADR-0036）。手动入口是 `/dual-mem dream-nightly`，也可开启夜间调度或会话结束触发；同一项目同一时刻只允许一个运行，多个触发合并处理。

_避免_: 睡眠整理、sleep 整理、自动记忆整理、后台改写记忆。

## 触发请求（dream trigger request）

做梦周期的一次待处理触发：每个项目最多一条排队请求，带项目键、请求身份、请求时间与会话。手动请求在已有排队时不重复入队、不覆盖已排队的内容；夜间与会话结束的重跑请求总是并入已排队的那条，原因合并。请求被认领后交给做梦运行，运行未启动时放回队列（ADR-0127）。

## 做梦运行（dream run）

一次做梦周期的执行：同一项目默认复用同一个持久会话，首轮新建会话时若已有做梦日志则注入一次有界做梦交接，后续每轮把本轮运行头与消息追加到已有会话，不重置也不再注入交接；pi-durable 自动压缩按需触发（ADR-0060）。模型只通过只读 `dream_*` 工具取数、通过工具提交报告和经确认队列落地的提案，结束时由 `dream_finish_dream` 收尾并写做梦日志。报告可用 `/dual-mem dream-view` 查看，失败的运行可用 `/dual-mem dream-retry` 重试，手动重置用 `/dual-mem dream-reset`（有运行在做梦时拒绝，重置后的新会话不带交接）。

_避免_: dream job、整理轮、训练轮、自动任务。

## 连续做梦会话（continuous dream conversation）

同一项目的所有做梦运行默认追加到同一个 pi-durable 持久会话：保留完整历史（含工具调用与结果）供后续轮次参考，自动压缩使用 pi-durable 默认参数（启用、reserveTokens 16384、keepRecentTokens 20000、backgroundTokens 32768）和当前做梦模型（ADR-0060）。只有新建会话时若已有做梦日志才注入一次性有界交接；手动 `/dual-mem dream-reset` 在无运行进行时清空当前项目会话，下一轮从干净上下文开始且不注入交接。

## 系统指令（dream system instructions）

做梦 agent 的固定系统指令，由 `src/dream.ts` 的 `buildDreamInstructions` 生成（只有带工具的单一版本）：角色与任务、数据边界、放置规则、工具契约、工作流程、准入门槛与输出契约。`src/dream-durable.ts` 把它作为持久会话的 `agentConfig.instructions` 传入，同一项目跨轮不变；它不同于每轮的运行头数据，也不同于新建会话时可能注入的一次性做梦交接。

_避免_: 做梦提示词（那只是每轮的用户消息数据）、全局提示词、主会话系统提示。

## 运行头（run-header）

每轮做梦运行第一条用户消息里包在 `<run-header>` 标签中的数据：项目基本信息、带描述的活跃共享域、本轮扫描窗口边界与确定性发现摘要。它只提供启动判断的少量线索，不含完整记忆索引、捕获正文或候选清单；更多内容由模型调用只读工具按需读取。旧版把整包数据放进 `<memory-data>` 的形态已移除。

_避免_: 记忆数据包、上下文快照、索引快照、payload 正文。

## 分层披露（layered disclosure）

做梦运行只把有界的运行头和工具契约放进上下文，捕获、记忆条目、文档与候选通过只读 `dream_*` 工具按需读取，输出和提案也通过工具提交；同一会话跨轮保留历史（含工具调用与结果），由 pi-durable 自动压缩按需摘要旧上下文，新建会话时若已有做梦日志才注入一次性做梦交接，手动 `/dual-mem dream-reset` 清空会话且不注入交接（ADR-0060）。这样避免把不断增长的全文和索引塞进每轮提示词，也让读取范围由模型按线索决定。

_避免_: 懒加载、按需注入、分页提示词、上下文裁剪。

## T0 捕获（T0 capture）

按项目分区存在 `captures/` 的原始观察记录，是做梦的未整理原料，不是记忆、不进注入：用户消息、可选的助手文本与思考，以及受 `capture.toolCalls` 控制的有界工具调用记录。命中注入或密钥规则的文本不会保存；成功消费的记录由做梦运行归档到 `archive/`。

_避免_: 会话日志、对话缓存、临时记忆、T0 条目。

## 扫描窗口（scan window）

一次做梦运行读取的本项目最新一段 T0 捕获，默认最新 120 条（`capture.window`）。窗口外的旧捕获不改动，只在运行摘要里报告数量；每轮只处理这个有界范围，避免历史捕获把上下文撑大。

_避免_: 增量、回看范围、lookback、全量扫描。

## 确定性发现（deterministic findings）

做梦运行开始前由代码直接算出、不依赖模型判断的整理线索：近重复条目、从未使用的条目、过期未用与超预算的库等。有界的摘要写进运行头（`<run-header>`）的 `Deterministic findings:` 段，完整线索详情通过只读工具 `dream_project_context` 按需读取。

_避免_: 模型结论、lint 结果、自动发现。

## 临时候选（provisional candidate）

做梦模型经提案工具暂存的待确认变更，存在 `provisional/`：一条候选是一项增删动作，带动作、作用域、域、分类、名称、说明、理由与状态。不是正式记忆、不进注入；用户确认后才写入记忆库并归档，被拒绝的保留判定与内容，让以后的做梦不再重复提（复核决定另记入 `reviews/` 审计）。

_避免_: 草稿、记忆草稿、待确认写入（那是只在内存里的 confirm 写入）、候选记忆。

## 提案 bundle（proposal bundle）

一次提交、需整体确认或拒绝的一组相关变更，存放在 `provisional/<编码后的项目键>/bundles/`：例如合并两条重复记忆是一条 upsert 加一条 delete。每个操作带基线指纹；确认前先按当前状态预检，基线不一致或任一步失败就整体回滚（ADR-0038）。

_避免_: 补丁、patch、批量操作、提案列表。

## 撤回提案（withdrawn）

dream 对整包提案的主动放弃，区别于用户拒绝（rejected）与策略拒绝（refused）：只适用于 pending、来源为 dream 的暂存或持久 bundle，整包迁入复核历史并记录 `outcome: withdrawn`、`by: dream`，不进入 `recentRejections()` 和拒绝指纹。常见触发是仓库文档或 LLM wiki 已经记录该事实。

_避免_: 拒绝、拒绝提案、删除提案。

## 做梦日志（dream journal）

每个项目持久保存的上轮做梦运行摘要：结果、错误、成功计数、检查点与报告摘录（错误与摘录各有长度上限）；不存完整的旧记忆数据包，也不存待审候选。新建项目会话时由它生成一次性做梦交接（ADR-0039、ADR-0060），手动重置不注入交接。

_避免_: 调试日志（那是 debug.log）、dream log 文件、变更日志。

## 做梦交接（dream handoff）

新建项目会话时（含旧存储迁移）由做梦日志生成的短文本，上限 2,000 字符，声明只是历史参考、以本轮数据为准；包含上轮结果、错误、上次成功计数、检查点与报告摘录。已有会话不再每轮注入，手动 `/dual-mem dream-reset` 后的新会话也不注入；上下文窗口不够时会自动缩短或省略。

_避免_: handoff 文档（docs/handoff-*.md）、会话摘要、压缩摘要。

## 隔离区（quarantine）

不安全的整理文本或模型提案留下的证据记录，位于 `<dataDir>/quarantine/`：只保存脱敏预览与哈希，不存原文。命中注入或密钥规则的提案会被拒绝并挡在待确认之外，用 `/dual-mem quarantine` 查看。

_避免_: 黑名单、垃圾箱、安全日志。
