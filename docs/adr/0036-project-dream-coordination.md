# ADR-0036 — 项目级 dream 单飞与多会话共享状态

## 背景

一个项目可以被多个 pi 会话同时打开。当前 dream 相关状态按会话拆开，但其中一部分实际上是项目级事实：

- 每个会话各自创建 `NightlyDreamScheduler`、`SessionEndDreamScheduler`，并各自维护本地 `dreamRunning` 和进度 widget。
- 防止重复调用模型的只有 `runDream()` 内部对 `captures/<encodedProjectKey>/dream.lock` 的抢占；抢锁失败的会话会把失败投影成本地 `outcome: "skipped"` 进度，nightly 调度器还会把 `overlap` 写入 skip 记录。
- dream 进度目前只有本会话的 `currentProgress`，以及 durable runtime 开启时写入 runtime document 的进度；local/fallback 运行没有共享进度，`dream-view` 的 `isDreamRunning` 也来自本会话回调。
- `PendingWrites` 是会话内存队列；dream 候选只在 `session_start` 从 provisional `active/` 目录拉取一次，另一个会话的候选新建、确认或拒绝不会自动出现在本会话，状态栏的 `pending` 数也按本地队列计算。ADR-0033 已定义共享候选的对账、计数和 stale 语义，但尚未实现。
- nightly 与 session-end 状态文件没有跨进程写入锁；多个会话可以同时读写项目调度状态，各自记录 skip 或覆盖对方的 `lastAttemptAt` / `lastSuccessAt`。
- 每个 scheduled run 在抢到 dream lock 之前就会创建 provider 与 durable runtime seams；多个会话可能同时打开同一项目的 durable JSONL 存储。

本 ADR 定义项目级 dream 执行权、共享状态和调度协调；pending 的展示与对账语义沿用 ADR-0033，不在这里重复定义。

## 决定

### 项目级协调者租约

- 每个 `projectKey` 同一时刻只有一个 dream 协调者（leader）。协调者由会话竞争租约产生，不要求额外的常驻进程；只有至少一个 pi 会话存活时才会运行 dream。没有会话打开时的行为不因本 ADR 改变。
- 租约文件为 `<dataDir>/dreams/coordinator/<encodedProjectKey>.json`，版本 1，至少包含 `projectKey`、`token`、`sessionId`、`pid`、`hostname`、`acquiredAt`、`heartbeatAt`。获取使用原子独占创建，持有者定期刷新心跳；心跳超过 TTL 视为过期，其他会话可以抢占。释放时必须校验 token，不能删除已被其他会话接管的租约。
- 只有租约持有者启动 nightly 和 session-end 调度器、计算调度计划、写入 schedule/session-end 状态。非持有者不创建调度定时器，也不把其他会话的运行记成本会话的 overlap/missed skip。
- `session_shutdown` 释放本会话租约并中止本会话发起的运行；正在运行的项目状态标记为 interrupted，而不是长期保持 running。其他存活会话在租约释放或过期后接管。
- 手动 `/dual-mem dream-run` 也经过项目级协调：已有活跃运行或持有者时，非持有者不调用 provider，只显示共享状态或写入合并的手动请求；没有租约时请求者可以获取租约后执行。一次手动请求最多产生一次后续运行，不能因为多个会话同时请求而重复调用模型。

### 共享 dream 状态

- 项目级状态文件为 `<dataDir>/dreams/state/<encodedProjectKey>.json`，版本 1。只有当前协调者写入；其他会话只读，使用临时文件加原子重命名更新。
- 状态包含两类字段：
  - `active`：`runId`、`sessionId`、`pid`、`hostname`、`startedAt`、`heartbeatAt`、`stage`、`model`、以及已有的记录/候选计数、`error`、`reportPath` 等展示字段。
  - `last`：最近一次运行的 `outcome`、`finishedAt`、`reportPath`、`error` 和必要的计数摘要。用户可见结果使用 `completed`、`failed`、`cancelled`、`interrupted`；调度器内部的 `unchanged` / `missed` / `budget` 不进入会话状态，锁竞争不是 `skipped`。
- 运行期间按阶段和心跳刷新 `active`；完成、失败、取消或中断时清除 `active` 并写入 `last`。读取方根据 `heartbeatAt` 与 TTL 判断活跃状态是否过期；过期状态显示为 interrupted/unknown，不能永久显示 running。
- 状态写入失败只影响展示，不阻塞 dream 本身；读取失败时保留最近一次可用视图，不能把缺失或损坏的文件当作“没有待确认项”或“没有 dream”。
- 所有会话的状态栏、dream progress widget 和 `dream-view` 都从这份项目状态读取运行/结果；本会话的 `currentProgress` 只作为触发重绘的本地事件，不再作为共享事实。durable runtime document 继续保存 transcript，但 live progress 不再依赖 durable 是否启用；local 和 fallback 运行同样写共享状态。
- 共享状态只保存元数据、计数、错误和路径，不保存用户正文或模型输出内容。

### 调度、活动与队列

- 任意会话的 `agent_settled` 只更新共享活动标记，不启动本会话的 dream 定时器。活动标记包含最近 settle 时间和项目 capture 活动摘要；协调者负责唯一的 session-end 定时器，并且只有在项目范围内没有新活动、经过 debounce 且满足最小间隔后才运行。
- 运行期间收到新的 session-end、nightly 或手动触发时，协调者记录一个合并的 rerun 请求；当前运行结束后，如果活动仍变化且需要运行，再执行一次。已有运行不能通过 skip 丢弃新活动，也不能被多个会话各自重复启动。
- nightly 的到期判断和状态写入只由协调者执行；现有 schedule 文件保留其状态字段，但不再允许并发读改写。调度状态写入需要文件锁或等价的单写者保证；非协调者只读。
- 活动、调度和请求标记使用独立的小文件或带版本字段的状态，写入采用原子替换；读取失败保留当前调度并稍后重试，不能因为一次读取失败把计划重置。

### 领域上下文与 durable 运行时

- 一次 dream 使用的共享域集合必须由项目级配置或请求快照确定，不能隐式取决于哪个会话成为 leader。共享状态记录本次运行的领域快照；调度运行使用项目级默认，手动请求使用请求时解析出的领域集合。
- 只有协调者在开始一次运行后打开可写的 durable runtime；非协调者不创建可写 runtime，也不在抢锁前初始化 provider/runtime。`dream-view` 对 durable 数据的访问保持只读，并补充读取项目共享状态。
- durable runtime 的 checkpoint 与 transcript 仍属于项目；运行中断时由下一次协调者按现有恢复逻辑继续或标记失败，不能依赖发起会话仍然存活。

### Pending 与共享计数

- 共享 pending 的权威来源仍是 provisional `active/` 目录，按 ADR-0033 在状态刷新、打开面板、confirm/reject 前进行拉取式对账；本会话 `PendingWrites` 只是视图缓存。
- 状态栏、进度和报告中的 pending 数使用对账后的共享计数加本会话本地计数，并显式区分 `shared` / `local`；不能只按本地 `pendingWrites.list().length` 计算。
- `writePolicy: confirm` 下的工具待确认项与 heuristic/model 会话本地项继续遵守 ADR-0033：只属于创建会话，不因本 ADR 自动变成跨会话共享项。

## 验收与测试计划（实现阶段）

- 扩展多会话测试（`test/integration/dream-concurrency.test.ts` 或新的 coordinator 集成测试）：两个会话同项目时只有一个协调者和调度器；只有一个模型运行；第二个会话显示共享 running/completed 状态，不显示 lock-contention `skipped`；手动 dream-run 不会并发调用 provider。
- 覆盖租约生命周期：心跳刷新、正常释放、会话关闭、进程崩溃后的 TTL 接管；旧租约 token 不能释放新租约；leader 退出时运行标记 interrupted，其他会话可以继续。
- 覆盖共享状态：local 与 durable runtime 都写 `dreams/state/<key>.json`；状态栏和 `dream-view` 在非发起会话可见；过期 heartbeat 显示 interrupted/unknown；损坏或缺失状态不会清空 pending 或错误显示 running。
- 覆盖调度：任意会话 settle 更新活动标记；项目级 quiet window 到期后只运行一次；运行中新增活动合并为一次 rerun；nightly 状态只由协调者写入，两个会话不会互相覆盖 schedule 或写入 overlap skip。
- 覆盖 pending：共享候选在两会话间可见，确认/拒绝后对账移除并显示 stale；状态栏与面板的 `shared` / `local` 计数一致；实现 ADR-0033 的既有验收项。
- 覆盖领域与 durable：不同会话的 session domain 选择不会改变 scheduled dream 的领域集合；非协调者不创建可写 durable runtime；运行中断后的恢复路径可验证。
- `npm run verify` 中的类型检查、lint、英文检查、文档检查和全部测试继续通过。

## 不在本次范围

- 不新增常驻后台 daemon 或跨会话 RPC、文件 watcher 或推送通知；跨会话变更仍通过共享状态读取与对账点反映。
- 不持久化 `writePolicy: confirm` 下的会话本地待确认项，不改变 ADR-0033 对本地 pending 的边界。
- 不改变 dream 的扫描窗口、模型调用协议、候选准入规则或 capture 内容格式。
- 不解决不同项目同时写共享 global 记忆的跨项目候选竞争；该项另行设计。
- 不改变现有 `dream.lock` 作为运行期崩溃保护的语义；协调者租约与运行锁各自负责调度所有权和单次运行互斥。
