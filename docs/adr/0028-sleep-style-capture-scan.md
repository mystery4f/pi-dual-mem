# ADR-0028 — Sleep 式捕获与项目窗口扫描

## 状态

已接受，作为实施依据（2026-12-17）。替代 ADR-0026 中“输入”一节的会话消息范围（其余做梦决策继续有效）。

## 背景

ADR-0026 的手动做梦只读取当前会话最近 5 条用户消息，加上当前可见的记忆库与用量线索；它看不到同一项目其他会话，也不记录工具活动。sleep 的扫描形状更完整：工作期间把观察写入按项目分区的临时层 T0，一次整理只读该项目最新 120 条 T0，同时带上同项目最多 120 条已有候选摘要；窗口外的记录要显式报告并留在 T0，只有成功消费的记录才离开 T0；模型调用失败、非法输出或无归属的记录一律留在 T0。

我们保持 pi-dual-mem 已有的信任边界：候选只进入审查，不自动写入；只有 `manual` 条目进入提示词注入（ADR-0024）；模型输出仍先过隔离扫描。睡眠式扫描不改变这些边界。

## 目标

- 为每个项目建立持久、跨会话的 T0 捕获缓冲区，记录用户真实提示与相关工具活动；助手最终文本与思考块仅在对应开关显式开启时捕获。
- 做梦扫描改成窗口模式：按项目读取最新 120 条活跃 T0 作为本次可消费窗口，同时每轮把该项目全部历史 T0（活跃 + 已归档、跨会话）完整带入模型，最多 120 条同项目候选摘要，保留现有记忆库/用量/确定性线索作为对照。
- 记录窗口内外数量、消费数量与剩余数量；只有一次成功且通过严格校验的模型调用才消费它实际扫描到的记录。
- 项目之间严格隔离；其他项目的捕获不会进入本次模型输入，混合项目批次按项目分开调用模型、只消费成功项目。
- 保留手动 `/dual-mem dream-run`、后台执行与 180 秒超时。

## 非目标

- 不做夜间定时或会话结束自动触发（仍分别对应 #36、#37）。
- 不做 Sleep 的 replay 效果测量（#38）。
- 不把 T1 候选注入提示词：候选仍是待审查项，确认后才成为 `manual` 条目；这保留 ADR-0024 的注入边界。
- 默认不捕获助手回复与思考/推理块（thinking）；两者分别由 `capture.assistant` / `capture.thinking` 开关控制，默认均关闭。
- 除本轮新增的 `capture.assistant` / `capture.thinking` 两个捕获开关外，不新增其他用户配置键；窗口与上限先用固定常量，等真实使用证明需要再开票。

## T0 捕获层

### 捕获开关

- `capture.assistant`（布尔，默认 `false`）：为 `true` 时捕获助手回复的 `text` 块，写入 `kind: "assistant"` 的 `text` 字段；为 `false` 时这些块完全不读取、不写入 T0。
- `capture.thinking`（布尔，默认 `false`）：为 `true` 时捕获助手消息的 `thinking` 块，写入 `kind: "assistant"` 的 `thinking` 字段；为 `false` 时完全不读取、不写入 T0。两个开关互相独立。
- 两项只写在用户级 `~/.pi/agent/pi-dual-mem.json`，`pi-dual-mem.schema.json` 增加对应布尔属性；项目 `.pi/pi-dual-mem.json` 仍不允许设置（沿用项目键白名单）。无效值按 `false` 处理并产生现有形式的配置 warning；配置沿用现有重读机制，变更只影响之后的事件，不回填旧 T0。
- 默认（两项均为 `false`）T0 只记录用户提示与工具活动，对齐 Sleep；助手最终文本与 thinking 都需要用户显式开启。

### 存储与项目隔离

- 每个项目使用 `<dataDir>/captures/<encodeProjectKey(projectKey)>/` 目录；沿用 `src/project-key.ts` 的 `encodeProjectKey`，避免路径转义和 Windows 保留名问题。
- 每条 T0 记录是独立 JSON 文件：`records/<id>.json`；成功消费后移动到 `archive/<id>.json`。独立文件避免跨会话并发追加 JSONL 时的截断与丢行，消费也只需原子移动被消费的那些文件。
- 记录格式：
  - 公共字段：`v: 1`、`id`、`projectKey`、`root`、`cwd`、`sessionId`、`createdAt`（ISO 时间）、`kind`。
  - `kind: "user"`：`text`，保存用户提示原文，去掉首尾空白，不截断正文（仍做 secret 脱敏与注入扫描）。
  - `kind: "tool"`：`tool: { name, outcome: "ok" | "failed", target?: string }`；`target` 是参数里代表性的路径、命令、模式或 URL 摘要，单行最多 240 字符；不保存完整参数对象和工具结果正文。
  - `kind: "assistant"`：`text?: string`（`capture.assistant` 开启时写入文本块）、`thinking?: string`（`capture.thinking` 开启时写入思考块）；字段保留完整文本、不截断正文（仍做脱敏与注入扫描）；`toolCall` 块不写入记录（工具活动走工具事件）；没有命中任何启用字段时不写记录。
- `id` 使用时间戳前缀加随机后缀（如 `20261217T154500123Z-7f3a9c2e`），按字典序即接近时间顺序；排序同时参考 `createdAt` 与 `id` 作为并列回退。
- `projectKey` 在捕获时用 `resolveProjectIdentity(cwd)` 得到派生键，再经当前配置的 `projectKey` / `projectAliases` 通过 `resolveProjectKey` 归一。记录同时保存 `root` / `cwd` 便于排查。
- 项目设置改变（修改 `projectKey` 或 alias）不会自动迁移旧的捕获桶；旧桶数据仍留在原目录，文档明确说明，迁移不在本轮。
- `dream-run` 在当前项目只扫描当前项目的桶；未来夜间批处理按桶逐个调用模型，某项目调用失败时其他项目继续，但只有成功项目的已扫描记录被归档。无项目归属的捕获不写入 T0（记录一次警告）。

### 捕获事件

- 用户提示：复用现有 `before_agent_start` 钩子里 `event.messageType === "user"` 的判断，捕获 `event.prompt`；空内容不写。同会话内相同文本在 10 秒内重复出现时只记一条，防生命周期重复触发。
- 工具活动：配对 `tool_execution_start`（拿 `args`）与 `tool_execution_end`（拿 `isError`），用 `toolCallId` 对应；`tool_execution_end` 自身没有 `args`，所以目标摘要在 `start` 时生成并暂存。
  - `target` 优先取常见参数键（`file_path`、`path`、`command`、`pattern`、`query`、`url` 等），做单行化与截断。
  - 跳过带 `parentToolCallId` 的嵌套工具调用，避免把子调用重复记成活动。
  - 跳过插件自己的 `dual_mem_*` 工具；其余顶层工具记录工具名、成功/失败与目标摘要。
  - `start`/`end` 暂存表按 `toolCallId` 清理，最多 200 项，`session_shutdown` 清空；只有 `end` 没有 `start` 时仍记录工具名与结果，但没有 `target`。
- 助手消息：复用 `message_end` 钩子，仅处理 `role === "assistant"` 的消息；按顺序拼接 `type === "text"` 的块存入 `text`（仅 `capture.assistant === true`），按顺序拼接 `type === "thinking"` 的块存入 `thinking`（仅 `capture.thinking === true`），跳过 `toolCall` 块；没有启用内容可写时不写记录。同样走安全处理、截断与同会话 10 秒去重；默认两个开关都关闭，因此什么也不写。
- 不捕获（硬排除，不受开关影响）：`tool_execution_end` 的 `result`、扩展注入的 custom message、slash 命令（命令不经过 `before_agent_start`）、`dream-run` 自身的后台模型调用与提示词。

### 安全与限额

- 写入前先做安全处理：secret-like 值替换为 `[redacted]`；若仍命中注入类规则（`injection-tag`、`role-marker`、`prompt-override`），整条跳过，不写 T0、不写隔离区，避免把注入原文持久化。每会话最多提示一次跳过的数量。
- 截断在脱敏之后进行，避免截断把 secret 片段变成看似完整的普通文本。
- 每会话的捕获写入串行化，用临时文件加原子改名写入；捕获失败不影响 agent 运行，每会话最多一次 warning。
- 每个项目活跃 T0 数量硬上限 10,000 条；达到上限后暂停捕获并每会话警告一次，不静默丢弃旧记录。
- `/dual-mem status` 在当前项目有活跃 T0 时显示一行 `captures: N active · M outside dream window`；有永久暂存候选时显示 `provisional: P pending · R refused`。窗口外堆积在状态里可见，而不是只能从候选数量猜。


### 隐私与保留

- T0 记录、checkpoint 与报告会保存用户原文、工具目标和（当开关开启时）助手文本/thinking；secret 脱敏仅基于模式匹配，不承诺完全去敏，使用者需了解本地存储边界。
- `archive/` 只增不减且不再被扫描；本轮不自动删除，文档说明可手动清理或以后单独立项确定保留天数。

### 多会话并发边界

- 捕获层每条记录独立文件，无需跨会话锁；同一项目并发 dream 仍由项目文件锁串行化。
- 暂存候选（T1）按候选文件串行化：`withCandidateLock` 使用 `active/<id>.json.lock`（token/pid/时间戳，30 秒无更新视为陈旧，最长等待 5 秒）；确认在锁内完成读取候选、写入记忆与归档，拒绝只在锁内把 pending 标为 refused。并发确认/拒绝只有一个生效，其余返回 stale。dream 运行在开始时快照活跃候选签名，保存阶段跳过已消失的签名，避免扫描或模型等待期间已确认的候选被重建；保存结果为 refused 时记 `refused-collision` 且不入队。
- 未来的常驻运行时收到新 T0 后应去抖、批量唤醒，不能每条消息触发一次模型调用；调度留给 #36/#37。
## 做梦扫描逻辑

### 窗口与输入

- 每次 `/dual-mem dream-run` 处理当前项目：
  - 读取当前项目活跃 T0 记录，按时间倒序取最新 120 条作为本次扫描窗口；不足 120 条则全部扫描。
  - 记录总数超过 120 时，计算并明确报告 `outsideWindow = total - scanned`；窗口外记录不进入模型、不消费，留在 T0 等下一次。
- 每轮模型输入同时包含该项目全部历史 T0 记录（`archive/` + `records/`，跨会话），按 `sessionId` 分组、组内按时间正序；历史正文完整带入，不做摘要、不裁剪旧消息。最新 120 条活跃记录只是本次可消费窗口，窗口外的活跃记录也作为完整历史的一部分进入模型，但不被本次消费。
  - 同一项目最多 120 条已有候选摘要（来自持久候选池，见下文）：包含 `pending` 与 `refused`，包含 id、状态、动作、目标库/域、category、name、description、reason；已确认晋升的候选移到归档，不再出现在摘要池。
  - 继续读取当前可见记忆库（global、当前项目 self、激活的共享域）的条目、来源、用量，以及现有的确定性线索（重复名、从未使用、长期未用、索引超预算）；这些继续提供给模型做去重、合并与清理判断。
- 删除 ADR-0026 中“当前会话最近 5 条用户消息”的特殊输入：当前会话的用户提示已经写入 T0，继续单独读会重复。
- 模型提示词仍把所有观察与记忆都视为数据而非指令；输出 JSON schema 保持不变（`report` + `candidates`，严格拒绝多余字段）。
- 窗口内记录在提示词中按 `sessionId` 分组展示：组按该会话最新记录时间排序，组内按时间正序，组头带 `sessionId` 与条数。
- 不存在“会话已结束”标记：同一会话后续消息会以相同 `sessionId`、新记录 id 写入 T0；已消费归档的旧记录仍会作为完整历史在每一轮带入模型，但不会再次进入可消费窗口或被重复处理。


### 项目线程与 checkpoint

- 每个项目维护一份持久 dream 线程 checkpoint（由 `DreamCheckpointStore` 管理，本地实现存于 `<dataDir>/dreams/projects/<encodeProjectKey(projectKey)>/checkpoint.json`）：只保存宿主状态——已扫描/待归档记录 id、轮次计数、最后成功时间等；不保存摘要替代消息。完整历史每轮都从 T0 记录（archive + records）重新构建并完整送入模型。
- 不再设置固定字符预算，也不做摘要或裁剪旧轮次；每轮把完整历史一次性送给模型。调用前按目标模型的上下文窗口做保守检查：总输入（含输出预留）超出 `contextWindow` 时 fail closed——不调用模型、不写报告与候选、不消费记录，并通知明确错误（需换更大窗口模型或手动处理）；不得静默摘要、截断或丢弃历史。provider 前缀缓存只是成本/延迟优化，不作为正确性依赖。
- 写入顺序与幂等：模型输出严格校验通过后，先原子写报告（临时文件 + rename）与暂存候选，再保存 checkpoint（把本批 record id 记入待归档集合），最后把记录移到 `archive/` 并保存最终 checkpoint。恢复时先处理 checkpoint 的待归档集合：能移动的记录补归档后保存 checkpoint；若仍有记录无法移动，保留待归档集合，立即以 `ok: false` 失败退出（不调用模型、不写报告/候选），通知警告并释放锁。若本次只完成补归档且没有新的可扫描活跃记录，则直接成功结束（不调用模型、不写报告），保留 `rounds`。归档完成但最终 checkpoint 保存失败会直接抛错；下次恢复按待归档集合补归档并跳过模型。报告写入失败返回 `ok: false`，不归档、不推进 `rounds`；恢复或最终 checkpoint 保存失败不再静默吞掉。

### 执行接缝

- `DreamExecutor`：输入 `DreamRunInput`（projectKey/root、完整历史 T0 与本次扫描窗口记录、记忆库/用量/确定性线索、候选摘要、checkpoint 状态、预算约束），返回通过共享严格校验的 `DreamRunResult`（`report` 与 `candidates`）。当前本地实现 `LocalDreamExecutor` 负责拼提示词、调用 `ctx.modelRegistry` 与解析校验；默认 `DurableDreamExecutor`（ADR-0031，初始化失败可回退）接入 pi-durable 的 Harness/Conversation/Task，宿主扫描、消费与候选写入逻辑不变；适配实现放在 `src/dream-durable.ts`（`DurableDreamExecutor` 与 `DurableDreamCheckpointStore` 在未打开 pi-durable 运行时 fail closed，防止另行重写一套）。
- `DreamCheckpointStore`：提供项目级线程状态的 `load`/`save`；默认由 pi-durable 文档存储适配；显式关闭 `dream.durable` 或初始化失败时使用本地文件实现（ADR-0031）。
- 不新增公共 `DreamModel` 接口；`DreamProvider.complete(prompt)` 保留在 `LocalDreamExecutor` 内部。T0/T1 文件存储、候选校验与隔离、确认写入、报告生成继续使用普通函数和现有存储，不为假设中的未来运行时做额外抽象。
### 候选暂存池（T1）

- 新增项目级持久候选池：
  - 活跃：`<dataDir>/provisional/<encodeProjectKey(projectKey)>/active/<candidateId>.json`；归档：同目录 `archive/<candidateId>.json`。
  - 候选 id 使用稳定格式 `dream-<8位十六进制>`；与规则整理的 `pending-N` 区分。
  - 活跃文件保存完整候选（动作、scope/domain、category、name、description、content、reason、创建时间、更新时间、状态 `pending` / `refused`、来源、关联的扫描窗口计数等）；确认并成功写入后移动到归档；拒绝只在活跃文件上标记 `refused`，保留文本与原因。
  - 待确认面板与 `/dual-mem confirm` / `/dual-mem reject` 继续是唯一审查入口；面板在会话启动时加载当前项目的持久 `pending` 候选，`dream-run` 新产生的候选也先写入暂存池，再进入当前会话的待确认队列。已确认或已拒绝的旧候选在面板中以最新状态为准，不重复显示。
  - 待确认队列支持外部稳定 id；`curate.maxPending` 是待确认 dream 候选的积压预警阈值，不是丢弃门槛：不限制从项目暂存池恢复的旧候选，达到或超过阈值时梦运行仍调用模型并继续入队新候选，仅在报告与状态显示积压警告。
- 拒绝是裁决，不是简单丢队列：`/dual-mem reject` 把持久候选标为 `refused`，保留在活跃池中供模型摘要与审计参考；候选与已拒绝候选按签名比较，签名 = `action + scope + domain + 归一化 name`（NFKC、小写、合并空白）。命中已拒绝签名的新候选不入队，报告记为 `refused-collision`。清除拒绝裁决不在本轮（需要时手工移走对应暂存文件，或以后开票）。
- 确认晋升走现有写入助手：`upsert` / `delete` 的 provenance、变更日志、用量清理、隔离扫描全部复用；成功后候选文件从 `active/` 移到 `archive/`。若候选在另一个会话已被确认或拒绝，操作返回 stale 并清掉本会话副本，不二次写入。

### 提示词组成与上下文上限

- 不再使用固定字符预算，也不做摘要或裁剪旧轮次；每轮把完整输入一次性送给模型：
  - 指示、输出格式与 JSON schema 作为固定部分。
  - 当前项目全部历史 T0（`archive/` + `records/`，跨会话，按 `sessionId` 分组、组内按时间正序，正文完整）；本批最新 120 条活跃记录同时是本次扫描/可消费窗口。
  - 最多 120 条候选摘要（来自持久候选池）。
  - 记忆库正文、来源、用量与确定性线索。
- 上下文窗口保护：调用前按目标模型的 `contextWindow` 做保守字符/ token 上限检查（含输出预留）；若总输入超出，则 fail closed：不调用模型、不写报告、不产生候选、不消费记录，并通知明确错误（说明超出量，提示换更大窗口模型或手动处理）。不得静默摘要、截断或丢弃历史记录。
- 120 条扫描窗口只决定本次可消费记录集合；全部历史记录始终进入提示词，不因窗口之外而被隐藏。
## 消费、失败与一致性

- 开始扫描时对当前项目加租约锁：`<dataDir>/captures/<encodedProjectKey>/dream.lock`，用独占创建写入 `{ v: 2, token, pid, hostname, sessionId, startedAt }`；运行期间每 30 秒刷新锁文件 mtime（heartbeat），锁超过 10 分钟没有刷新才视为陈旧。同项目另一个 dream 正在运行时提示 `Dream is already running for this project.` 并退出。陈旧锁通过原子 rename 隔离后重新检查，旧持有者的 `release()` 不会删除新持有者的锁；写入型阶段前校验 token 仍属于本次运行，丢失则停止后续写入。进程内 `dreamRunning` 守卫保留。
- 扫描开始时固定快照（record id 列表与文件内容）。模型调用期间新写入的记录不属于快照，不被消费。
- 模型调用失败、超时（保持 180 秒）、模型未找到、未配置认证、返回非法 JSON 或严格校验失败：不写报告、不写候选、不移动任何记录，全部留在 T0。
- 解析模型响应时必须检查 `stopReason` 与 `errorMessage`：只接受正常完成且内容非空的响应；`error`、`aborted` 或中途失败响应视为模型调用失败，不写报告/候选、不消费任何记录，也不提供流式续传；下一次运行重新扫描窗口。
- 模型返回通过校验的结果（包括 `candidates: []` 的 “无候选/No proposals” 情况）：写入报告、处理候选与暂存池，然后只把本次扫描快照中实际成功读到的记录从 `records/` 移到 `archive/`；移动失败的记录留在 `records/`，下次可重读。候选因无效、重复或 `refused-collision` 被跳过不影响消费，因为模型已经成功读取了这些记录。
- 报告/候选写入、checkpoint 更新与归档移动遵循“项目线程与 checkpoint”的顺序与幂等规则；报告通过临时文件 + rename 原子写入；归档移动失败时保留待归档集合，下次运行先重试补归档，未清空则失败退出而不调用模型。
- 取消与中断：`AbortSignal` 在每个写入型阶段前（锁校验之后）检查，报告临时文件写入与重命名前后检查，归档循环逐条前检查；模型返回后、候选入队/报告/checkpoint/归档前取消时返回 `ok: false, cancelled: true`，不产生报告、候选、checkpoint 或归档。已完成的原子写入不回滚，checkpoint/报告的幂等规则交由下一次运行继续；pi-durable 等待通过 `conversation.abort()` 中断。调度器收到 `cancelled: true` 时不写状态文件（session-end 不推进 `lastAttemptAt`/`lastActivityKey`/`lastError`，nightly 不记录失败或退避）。
- 损坏或无法解析的记录文件不计入扫描，不消费，报告 `unreadable` 数量；留在 `records/`。
- 报告文件 `<dataDir>/dreams/<timestamp>.md` 增加宿主生成的统计头：
  - `t0: total N · scanned W · outsideWindow O · consumed C · remaining R · unreadable U`
  - `candidates: queued Q · duplicates D · refusedCollision F · quarantined X · skipped S`
  - `pending dream: P / M`；当 P 达到或超过 M（`curate.maxPending`）时下一行输出 `warning: pending dream backlog: ...`，仅作积压提示，不阻止继续入队与消费
  - 模型返回的 `report` 文本与候选清单继续写在同一份报告里；统计数字由宿主写出，不依赖模型声称。
- 同一项目多会话并发捕获安全（独立记录文件）；同一项目并发 dream 由文件锁串行化；不同项目未来可并行分别调用模型。

## 固定常量（本轮）

- `CAPTURE_WINDOW = 120`（默认值；用户配置 `capture.window` 覆盖）
- `CANDIDATE_SUMMARY_WINDOW = 120`（默认值；用户配置 `dream.candidateSummaryWindow` 覆盖）
- `CAPTURE_TOOL_TARGET_LIMIT = 240`
- `CAPTURE_DEFAULT_ASSISTANT = false`
- `CAPTURE_DEFAULT_THINKING = false`
- `CAPTURE_MAX_ACTIVE_PER_PROJECT = 10000`
- `CAPTURE_DEDUPE_WINDOW_MS = 10000`
- `CAPTURE_LOCK_STALE_MS = 600000`
- `CAPTURE_LOCK_HEARTBEAT_MS = 30000`
- 不再设置固定提示词字符预算；改为按目标模型 `contextWindow` 检查，超限 fail closed。
- 既有 `DREAM_PROVIDER_TIMEOUT_MS = 180000` 保持不变。

## 审查相关补充

- `/dual-mem pending` 面板显示恢复的持久 `dream-*` 候选与本次会话新候选；确认/拒绝仍走原有按键，`/dual-mem status` 与状态栏计数继续按来源统计（dream/heuristic/其他）。
- 拒绝后的暂存记录不进入待确认队列，但保留在活跃候选池中供下一次扫描摘要与 `refused-collision` 判定；模型摘要中明确标 `refused`，提示不要再次提出同一候选。
- 候选文本进入暂存池和待确认前继续经过现有 `scanTextForQuarantine`；命中写隔离区（source `model`），不产生普通候选。

## 实施切片

- 捕获层：`src/capture-store.ts`、捕获钩子（含 `capture.assistant` / `capture.thinking` 开关与 schema）、脱敏与限额、状态栏/状态输出、单测。
- 暂存候选池：`src/provisional-store.ts`、稳定 id 与待确认面板/确认拒绝联动、拒绝裁决与碰撞、单测与集成测试。
- 做梦扫描：窗口选择与统计、候选摘要、完整历史拼接与模型上下文上限 fail-closed 检查、项目线程与 checkpoint（含崩溃恢复幂等）、`DreamExecutor`/`DreamCheckpointStore` 接缝、消费与文件锁、报告统计头；`src/dream.ts` 与 `src/index.ts` 更新。
- 文档与验证：ADR-0026 输入节标注由本 ADR 替代、更新 `skills/pi-dual-mem/SKILL.md`，补齐 `npm run verify` 与 `npm run check:english`。

## 被否决的选项

- **把当前会话最近 5 条用户消息继续作为独立输入**：与 T0 捕获重复，且无法覆盖历史会话；统一由 T0 承担。
- **把捕获记录写成单个 JSONL 追加文件**：多会话并发追加与消费裁剪容易半行或丢数据；独立记录文件加原子移动更可靠。
- **让 T1 候选像 Sleep 一样注入提示词**：会绕过 ADR-0024 的“只有 manual 注入”边界；保留人工确认后再注入。
- **拒绝只丢弃不出裁决**：同一个错误候选会被反复提出；持久拒绝裁决与签名碰撞避免循环，同时保留审计轨迹。
- **默认自动捕获助手回复或思考/推理块、或捕获工具结果正文**：体积大且 secret 与噪声暴露面高；工具结果正文永不捕获，助手文本与 thinking 默认关闭，只有显式打开对应开关才写入。
- **把扫描窗口、候选上限做成配置键**：先固定常量，避免旋钮膨胀；需要时再单独立项。
- **不报告窗口外数量或从候选数推断扫描量**：计数必须由宿主显式打印，避免缓冲堆积被隐藏。

## 已确认决定

- 接受两个配置键名 `capture.assistant` 与 `capture.thinking`（用户级布尔、默认 `false`、互相独立），开关开启时仍走同样的安全处理、截断与去重。
- 接受项目级持久候选池：跨会话恢复 `pending` 候选，`refused` 保留为裁决并阻止同签名候选再次入队。
- 本轮不把 T1 候选注入提示词，保持仅 `manual` 注入；T1 活跃/归档文件使用 JSON 作为内部状态，面板与报告负责渲染文本。
- 接受 120 条可消费窗口、120 条候选摘要与其余固定常量（包括两个捕获开关默认关闭）；每轮完整历史不带摘要；上下文超出模型窗口时 fail closed（不调用、不消费并报错）。
- 接受项目级 dream 线程 checkpoint（只存宿主状态）、`DreamExecutor`/`DreamCheckpointStore` 两个接缝，以及上述失败恢复、隐私保留与并发边界约定。

## 后续修订

- 窗口配置化：`capture.window`（dream 扫描 T0 窗口，默认 120）与 `dream.candidateSummaryWindow`（dream 提示词候选摘要条数，默认 120）改为用户级正整数配置键；`CAPTURE_WINDOW` / `CANDIDATE_SUMMARY_WINDOW` 保留为默认常量。
- 工具调用捕获已由 ADR-0030 移除（`kind: "tool"` 仅保留历史读取兼容）；其余捕获/扫描决定仍有效。
