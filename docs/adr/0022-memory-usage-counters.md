# ADR-0022 — 记忆使用计数（注入与读取信号）

## 背景

v3 目前只有容量（索引字符数）、改动日志和 undo，没有任何「这条记忆有没有被用到」的证据：索引每轮注入不代表模型读了它，模型主动 `dual_mem_read` 也不代表用户需要它。没有使用信号，就无法评估策展规则（`/dual-mem audit` 的四条判据只猜该删，不看是否被用），也无法和外部记忆代理比较。

条目自 ADR-0016 起是一个手可编辑的 Markdown 文件，frontmatter 解析严格拒绝未知键；改动日志 `changes.jsonl` 服务于写入审计与 undo；会话快照按会话冻结在会话记录里。计数不能破坏这三条既有契约。

## 决定

### 计什么

- **注入命中（`injections`）**：一条条目的索引行进入一份**新建**的快照（会话首轮、`/dual-mem refresh`、`session_compact` 重建），记一次。同一快照被后续轮次复用、或在分支上从会话记录读回，不再计数；被注入预算截断隐藏的条目不计。一个快照算一次事件，不按轮数计，避免长会话把计数刷爆。
- **读取命中（`reads`）**：`dual_mem_read` 带 `name` 且成功定位到唯一一条并返回正文，记一次。零命中、多条候选、报错调用都不计。
- **列表命中（`lists`）**：条目出现在模型实际看到的列表输出里，记一次：`dual_mem_read` 不带 `name` 返回的索引中出现的每条条目，以及 `dual_mem_list_memories` 当页实际返回的每一行（受筛选与 `limit` / `offset` 约束，`includeBody` 不影响计数）。
- 人与管理面命令不计：`/dual-mem show`、`/dual-mem status`、`/dual-mem audit`、`/dual-mem log`、状态栏 widget 都不碰计数，避免人工查看污染使用信号。
- `dual_mem_upsert`、`dual_mem_delete`、`dual_mem_move` 不作为使用命中；它们只维护计数的归属。

### 存在哪里

- 单一侧车文件 `<dataDir>/usage.json`，与 `changes.jsonl` 同级；不写进条目 frontmatter、不写进 `entries/` 目录、不写进 `changes.jsonl`、不写进会话快照。
- 结构：`{ "version": 1, "entries": { "<store>/<name>": { "injections": N, "reads": N, "lists": N, "lastUsedAt": "<ISO 时间>" } } }`。
- 键是「条目目录相对 `dataDir` 的路径 + 条目 `name`」（如 `global/entries/<name>`、`domains/self/<编码后的项目键>/entries/<name>`、`domains/shared/<域>/entries/<name>`）。`name` 是 ADR-0016 的定位键；不用裸 `self` 作键，因为同一 `dataDir` 下多个项目的自身域目录不同，会互相撞计数。
- 写入：读-改-写，走 `<dataDir>/usage.json.lock`（沿用 `withLock`），临时文件加 rename 原子替换。计数是尽力而为：写失败、锁冲突、文件损坏一律不阻塞读取、注入或写入路径，损坏文件按空计数处理，下次写入覆盖重建。
- 条目改名等于新键、从零计；`upsert` 按同名替换保留计数。`delete` 删除该条目的键；`move` 把计数搬到目标库同名的键（目标同名已存在会被 move 拒绝，不做合并）。`undo` 只反向条目文件与改动日志，**不回滚计数**——读过的历史不是内容，不该被撤销。旧的 `.bak` 与 `<dataDir>-bak` 备份树不包含 `usage.json`，也不从备份恢复计数。
- 手改条目文件（改正文、改 frontmatter、增删文件）不触碰 `usage.json`；库中已不存在的键在展示时忽略，不做后台清理。

### 暴露与重置

- `/dual-mem status` 暴露计数：每个库追加一行 `counters: injections N · reads N · lists N · never read N`（`never read` = 该库中 `reads` 与 `lists` 都为 0 的条数），并在末尾打印 `usage file: <dataDir>/usage.json`。状态栏 widget 不显示计数。
- `/dual-mem audit` 保持既有四条只读判据不变，不读取计数；计数驱动的策展判据留待真实数据出现后再开票。
- 重置：`/dual-mem status reset` 删除 `usage.json` 并打印确认；直接删除该文件等价。不需要额外参数或新配置键。

### 隐私

- `usage.json` 只存整数计数和最后一次使用时间，不存查询词、工具参数、会话 ID、正文、路径之外的设备或用户信息，不保存逐次事件日志。
- 计数永不进入系统提示、会话快照、工具输出和工具卡片；只出现在本地 `/dual-mem status` 输出与文件本身。插件不联网发送计数。若用户自行同步 `dataDir`，该文件随数据目录同步，由用户控制。

## 被否决的选项

- **写进条目 frontmatter**：`parseEntryFile` 的 `KNOWN_KEYS` 严格拒绝未知键，手改旧文件会变无效；每次命中都会改写条目、刷新 `modified` 并产生 `.bak`，破坏备份与 undo 语义。
- **追加到 `changes.jsonl`**：改动日志是写入与 undo 的记录，每次读取注入都追加会无限膨胀，还把「读」混进可撤销的写历史。
- **存在会话快照里**：快照按会话冻结且随会话文件走，跨会话没有持久信号，无法比较条目长期使用。
- **每条一个侧车计数文件**：把 `entries/` 目录变成两倍文件数，备份和手搬条目都要跟着搬，恢复时容易半套。
- **按轮计注入命中**：一次快照每轮都渲染，按轮计分只反映会话长度，不反映条目是否被看到。
- **读取也计入 `/dual-mem audit`**：审计输出会把几百条零使用条目全列成候选，第一版就制造噪声；先做可核对的总量信号。

## 后果

- 条目文件格式、手编辑流程、备份树与 undo 契约全部不变；`usage.json` 是独立、可丢弃的外挂状态。
- 写计数增加一次锁内读写（注入按快照、工具按调用），失败被吞掉；最坏情况丢一次计数，不影响记忆本身。
- 改名、移动、删除的计数归属有明确语义；用户可以从 `/dual-mem status` 与 `usage.json` 直接看哪些条目从未被读。
- 插件输出与技能文档需要同步 `/dual-mem status reset` 与 counters 行。

## 实施切片

- **票一：计数存储模块**。新增 `src/usage.ts`（或并入现有工具模块）：读写 `<dataDir>/usage.json`、锁与原子替换、按相对条目目录 + `name` 建键、损坏文件按空处理、`reset`、`delete` / `move` 归属维护；同步新增计数存储单测，覆盖并发写入、损坏文件、键命名与重置。
- **票二：注入命中记录**。让注入预算结果带出最终保留的条目键，在 `SnapshotService` 新建快照路径（会话首轮、`refresh`、`session_compact`）记 `injections`，复用快照与被截断条目不计；测试 `test/integration/injection.test.ts` 或 `test/integration/snapshot.test.ts`。
- **票三：读取与列表命中记录**。`dual_mem_read` 带 `name` 成功返回正文记 `reads`；无 `name` 返回索引、`dual_mem_list_memories` 当页返回行记 `lists`；失败调用与斜杠命令不计；测试 `test/unit/tool.test.ts`、`test/unit/list-memories.test.ts`。
- **票四：status 暴露与重置**。`/dual-mem status` 每库追加 counters 行与 usage file 路径，新增 `/dual-mem status reset` 删除文件；同步 `skills/pi-dual-mem/SKILL.md` 命令说明；测试 `test/integration/command.test.ts`。
