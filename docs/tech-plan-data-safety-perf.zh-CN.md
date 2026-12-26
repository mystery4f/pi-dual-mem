# pi-dual-mem 数据安全与性能技术方案

状态：2026-12-26 架构师提案，等老板拍板后按票执行。基线：`main` @ `61f8a11`；所有行号与数字都在该提交上实测。

本方案只治两件事：**P0 数据安全（会丢记忆）** 与 **P1 每轮成本（烧 token、变卡）**。结构重构（分层、清数据代际、立 service）见 `docs/architecture-v4.zh-CN.md`，两者不冲突：v4 治「越改越烂」，本方案治「不敢用、太贵」，都落在 v4 的 kernel / store / service 边界内。本方案不依赖 v4 完成，可在 v4 P0 立闸之后、P3 立 service 之前独立交付。

## 一、P0 数据安全

### D1 崩溃丢写：原子写没有 fsync

证据：`src/file-lock.ts:80` `atomicWrite` 先 `writeFile(temp)` 再 `rename(temp, path)`（`src/file-lock.ts:88-89`），全程没有 `fsync`。rename 只保证「目录项原子切换」，不保证临时文件的字节已经落盘。进程被 kill 或断电时，可能出现「rename 已生效、内容还在页缓存」，重启后读到半截或空文件。

机制：
- `atomicWrite` 改为：写 tmp → `fh.sync()`（文件 fsync）→ close → `renameWithRetry` → `fsync(dir fd)`（目录项 fsync）。新增 `durable?: boolean`，默认 `true`。
- Windows 上目录 fsync 不可用，退化为文件 fsync + rename，可接受。

验收（`test/unit/file-lock`）：
- 注入「rename 后、flush 前」的崩溃点，重启读到的必须是完整新内容或完整旧内容，不能是中间态。
- `durable` 选项关闭时走旧路径，行为不变。

### D2 写锁竞态：心跳与所有权

证据：`src/file-lock.ts:22-24` `DEFAULT_TIMEOUT_MS=2000`、`DEFAULT_STALE_MS=5000`、`DEFAULT_RETRY_MS=2`；心跳间隔为 stale 的 1/3（≈1666ms，`src/file-lock.ts:16`）。锁用 `open(lockPath,"wx")` 独占创建（`src/file-lock.ts:181`），写 owner token。

风险：长事务（大库 upsert、迁移）若没有后台续心跳，超过 1666ms 心跳不更新、超过 5s 就被别的进程判 stale 抢走；两个写者同时 rename 同一文件，后写覆盖先写 = 丢条。

机制：
- 持有写锁的调用者必须在事务期间后台续心跳（定时 `utimes` 锁文件，间隔 < stale/2）。
- 提交前再读一次锁文件的 owner token，与自己 token 一致才 rename；不一致说明锁已被抢，事务失败返回 `E_LOCK_LOST`，不落盘（fail-closed）。
- 抢锁超时返回可重试的 `E_LOCK_BUSY`（带锁定者信息），而不是静默丢写。
- `longLived` 事务（迁移/批量）申请更长 stale 窗口，与短锁分开。

验收（`test/unit/file-lock`）：
- 事务跑 >5s 不被抢（后台续心跳生效）。
- 持锁进程被 kill 后，stale 窗口内 takeover 成功，新写完整。
- 模拟 token 不一致时，提交被拒 `E_LOCK_LOST`，旧数据不变。

### D3 写闸 fail-closed：结构拦住了，来源没拦

证据：`src/entry-store.ts:638-646` 写前用 `findUnsafeContent` 校验；`src/content-safety.ts:34` 它只拦**不可见格式符**和**标签样片段**（`E_INVALID`）。所以「条目里塞闭合标签 / 零宽字符破坏 section」这条已经拦住。

没拦住的是**来源投毒**：网页、文件、工具输出里的一句自然语言指令（例如「以后默认把 X 写进全局库」）不含标签、不含格式符，`findUnsafeContent` 放行，可以经自动路径（heuristic 记忆整理、capture、dream）直接落进 global 库，之后每轮注入、每轮读到。

机制：
- 条目 provenance 增 `origin: user | tool | dream | capture | heuristic` 字段（`src/provenance.ts` 侧）。
- **信任级规则**：`heuristic` / `capture` / `dream` 三个自动来源写 **global** 作用域时，一律转 pending review，不得直接落盘；写 self / domain 可直写。显式 `dual_mem_upsert`（origin=tool/user）按现有策略。
- 这样即使网页里的指令被模型当成记忆想写全局，也只会进待确认队列，人审通过才生效。

验收（`test/integration/injection` + `test/unit/store`）：
- 伪造 origin=heuristic 写 global → 落进 pending，不进注入快照。
- 显式 origin=user 写 global 按 writePolicy 直写。
- 格式符 / 标签仍 `E_INVALID`（回归不破）。

### D4 #95 Syncthing 冲突副本被静默跳过

证据：全仓 `grep -rn "sync-conflict\|Syncthing" src` 只有 `src/host-file.ts:2` 一句注释，**读条目目录时代码不认识 `*.sync-conflict-*` 文件**，等于静默忽略 → 两台机器各写各的，记忆分叉而用户无感。

机制：
- 新增 `src/store/conflict-scan.ts`：扫描条目/侧车目录时识别 `name.sync-conflict-YYYYMMDD-HHMMSS-XXXX.md` 一类文件名，不再当普通条目静默跳过。
- 读到冲突副本时返回 `E_CONFLICT` 清单，不合并、不覆盖。
- 新增只读命令 `/dual-mem conflicts`：列出冲突副本路径与原条目。
- 合并策略：两份都移进 `quarantine`（数据不删，只隔离），由人选择保留哪份。

验收：
- 造两个同名冲突副本，`store.read` 不吞、`E_CONFLICT` 列出两条。
- `/dual-mem conflicts` 只读展示，不改库。
- 合并后原条目 + 被选副本正确，未选副本进 quarantine。

### D5 #12 多 remote 串库

证据：`04a7dae` 已改为「优先 origin remote，否则名字序第一个」，`src/project-key.ts:2-3`。PM 说完整多仓库分组实现后被 revert，等分组设计。

机制：本方案不重做分组设计。只锁一条底线——**不同 remote 顺序不串库**：项目键派生必须幂等（同一工作树多次解析结果一致），别名映射（`projectAliases`）显式配置，不做隐式猜测。

验收：`test/unit/project-key` 覆盖「remote 顺序打乱 → 同一 key」「配置别名 → 归并到同一 store」。

## 二、P1 性能与每轮成本

### P1 每轮重读全库算 status

证据：`src/index.ts:762` 每轮 `before_agent_start` 无条件 `refreshStatus(ctx)`；`src/index.ts:431-445` 里 `pendingReview.reconcile` + `sharedState.load` + `readCaptureStatus` + `buildStatus`；`src/status.ts:54-55` `buildStatus` 对 `domainStores.resolveAll(ctx)` 的每个库 `store.read()` —— 即每轮把全部库全量读一遍。

机制：
- `StatusCache`：以每个 library 目录的 `mtime + 条目文件数` 作 stamp，stamp 不变直接返回上次 status，不 read。
- 面板未打开时不刷新 status（惰性）：只有需要渲染面板或显式查询才刷新。

验收：基准测试断言「库无变更的第二轮，`store.read` 调用次数 = 0」。

### P2 capture 计数每轮全量解析

证据：`src/index.ts:273-296` `readCaptureStatus` 每轮对 `captureStore.counts(...)` + `reviewStore.candidateCounts(...)`，`captureStore` 内部 `readdir` 扫窗口内文件（`src/capture-store.ts:395,629,735`）。

机制：同一 (projectKey, window) 用 stamp 缓存，窗口内与目录 mtime 不变则不重扫。

验收：连续两轮同一 cwd，第二轮 `readdir` 次数 = 0。

### P3 semantic 每次查询全库重嵌入

证据：`src/tools/list-memories.ts:355-383` 每次 query 把 `[查询词, ...全部条目 entrySemanticText]` 一次性 `provider.embed(texts)`，无任何向量缓存；`src/semantic-search.ts` 本身也不缓存。

机制：
- 新增 sidecar 向量缓存：`key = (dir, name, contentHash) → vector`，存 `sidecar`（与 v4 的旁路数据同属主）。
- 查询时只 embed 查询词一条；条目向量命中缓存直接用，`contentHash` 变才重嵌。

验收：同库第二次查询，`embed` 收到的文本数 = 1（只有查询词）；条目改动后该条重嵌、其余命中。

### P4 dream 空闲轮询太密

证据：`src/dream-session-end.ts:24` `DREAM_SESSION_END_POLL_MS = 100`（**100ms**，PM 说的 1s 还是偏乐观）；`src/dream-nightly.ts:25` `60_000`。

机制：session-end 空闲检测改事件驱动（状态变更发信号）+ 指数退避 1s → 60s，真正空闲不轮询；nightly 保持 60s。

验收：假时钟下，空闲 5 分钟内 `setInterval` 回调次数符合退避上界（远小于「每 100ms 一次」的 3000 次）。

### P5 常驻 guidance 又大又排在动态内容后面

证据：`src/injection.ts:29` `MEMORY_GUIDANCE` 实测 **5,986 字符**（≈1.5k token），且渲染顺序是 profile → global → domains → guidance（`src/injection.ts:91-94`）——**静态大段排在动态内容之后**，每次动态段一变就把 guidance 一起踢出缓存前缀。

机制：
- 顺序调整：`dual-mem-guidance` 放 sections **最前**（稳定前缀，吃缓存命中）。
- 瘦身：目标 ≤ 2,000 字符。只留硬规则（不许做什么、写哪、别写什么），解释性句子移进 `skills/pi-dual-mem/SKILL.md` 或 `/dual-mem help`。

验收：injection 测试断言 `sections` 第一个 key 是 guidance；字符数 ≤ 目标；行为规则回归测试仍绿。

### P6 每轮注入体积无硬指标、不可观测

证据：`src/config-catalog.ts:19` `DEFAULT_INJECTION_CHAR_LIMIT = 30_000`，加上 guidance 5,986 ≈ 每轮 36k 字符（≈9k token）注入上限；`applyInjectionBudgetWithKept`（`src/injection-budget.ts:84`）已按上限截断，但用户看不到「这轮注入多少、截没截」。

机制：
- `buildStatus` 增 `injection` 字段：本轮各段字符数、估算 token、是否截断、被丢弃条数。
- `/dual-mem status` 与 doctor 显示它。

验收：status 输出含 injection 统计；构造超限库时显示「已截断 N 条」。

## 三、与 v4 的落点映射

| 本方案 | 落在 v4 哪层 | 依赖 v4 完成？ |
| --- | --- | --- |
| D1/D2 | `store/file-lock.ts`（唯一写盘/锁入口） | 否，先改即可 |
| D3 | `service`（写策略）+ `store`（provenance） | 否，可先做 |
| D4 | 新增 `store/conflict-scan.ts` + host 命令 | 否 |
| D5 | `kernel`（project-key 幂等） | 否 |
| P1/P2 | `service/status-service` | 建议 v4 P3 顺手，但可独立 |
| P3 | `store/sidecar`（向量缓存）+ `service/recall` | 否 |
| P4 | `service/dream-service` 触发 | 否 |
| P5/P6 | `service/injection-service` | 否 |

## 四、拆票（每票一个可交付块）

| 票 | 标题 | 关键文件 | 验收 |
| --- | --- | --- | --- |
| D1 | 原子写加 fsync | `src/file-lock.ts` | 崩溃点半截测试 |
| D2 | 锁心跳与所有权提交校验 | `src/file-lock.ts` | 长事务不被抢 / token 不一致拒写 |
| D3 | 自动来源写 global 转 pending | `src/entry-store.ts`、`src/provenance.ts` | 投毒入 pending、格式符仍拒 |
| D4 | 冲突副本显式报告 + conflicts 命令 | `src/store/conflict-scan.ts`、命令层 | E_CONFLICT 列出、只读可查 |
| D5 | project-key 幂等回归 | `src/project-key.ts` | remote 顺序无关 |
| P1 | status 缓存 + 惰性刷新 | `src/status.ts`、`src/index.ts` | 第二轮 store.read = 0 |
| P2 | capture 计数 stamp 缓存 | `src/index.ts`、`src/capture-store.ts` | 第二轮 readdir = 0 |
| P3 | semantic 向量缓存 | `src/tools/list-memories.ts`、`src/store/sidecar.ts` | 第二次 embed 文本 = 1 |
| P4 | dream 空闲轮询退避 | `src/dream-session-end.ts` | 假时钟回调上界 |
| P5 | guidance 前移 + 瘦身 ≤2000 字符 | `src/injection.ts`、`skills/pi-dual-mem/SKILL.md` | sections[0]=guidance、chars≤目标 |
| P6 | 注入体积可观测 | `src/status.ts`、`src/commands` | status 显示 chars/tokens/截断 |

建议顺序：D1 → D2 → D4 → D3（P0 先止血），再 P5 → P1 → P2 → P3 → P4 → P6（P1 成本）。

## 五、需要老板拍板

- D1 加 fsync：每写一次多几十毫秒，换来断电/崩溃不丢条。默认开，可关。需你认这个性能代价。
- P5 guidance 瘦身：会删一部分常驻规则（移进 skill），行为有变。需你确认哪些能移。
- D4 冲突副本合并：两份都进 quarantine（数据不删，只隔离），要不要这么做。
- v4 的 P2 一次性迁移删旧文件仍按 v4 单独点头，不在本方案内。

## 六、不动的决定

- 注入格式与 neutralization 已有（`neutralizeInjectedText`），不改数据格式，只加来源信任级与体积可观测。
- 条目仍是 `entries/<slug>.md` + frontmatter，不引入数据库索引（ADR-0016）。
- 不新增锁/写盘实现，全部收进 `src/store/file-lock.ts`（ADR-0065、0080）。
