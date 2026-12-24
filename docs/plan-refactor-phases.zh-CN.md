[English](plan-refactor-phases.md) | 简体中文

# 计划：pi-dual-mem 分阶段重构

状态：2026-12-23 应用户要求写的提案。阶段 1 到 4 已获批并于同日落地；阶段 5 的 `src/dream.ts` 拆分已在 ADR-0077 落地，`src/commands/memory.ts` 拆分已在 ADR-0087 落地，其余拆分没有排期。一个阶段只有用户点头才开始，开始后的第一步是把引用的每一行重新对照当天的源码。

基线：`main` 的 `13fec1c`。行数是该提交上的 `wc -l`：`src/` 有 66 个模块、38,852 行；`test/` 有 112 个文件、38,778 行。

## 相关文档

- `docs/idea-backlog.md`（2026-12-20 分诊）已经列了大部分成本类发现。本计划只引用它的分组和条目编号（`A` 组数据安全、`C` 组维护），不再复述；本计划补的是清单缺的三样：确切位置、先后顺序、每一步的证明。
- `docs/persistence-architecture.md` 是插件读写的每个文件的地图，已经写明条目写入不是原子的。
- `docs/adr/` 存放已定契约。哪个阶段要改契约，就先写一份 ADR，写明被否决的选项。

## 发现

| # | 发现 | 证据 | 性质 | 阶段 |
| --- | --- | --- | --- | --- |
| 1 | 提交前检查在这台 Windows 机器上过不了，所以这里每次提交都绕过它 | `.githooks/pre-commit` 对暂存树跑 `npm run verify`。2026-12-23 改动前实测：`test/unit/capture-clean.test.ts` 有 4 个用例报 `EPERM: operation not permitted, symlink`；1051 个通过，5 个跳过。第 393 行的权限用例已经用 `it.skipIf(process.platform === "win32" \|\| process.getuid?.() === 0)` 跳过，那 4 个软链接用例没有 | 缺口 | 1 |
| 2 | 没有检查管 ADR 编号和双语文档配对 | 有两个文件都是 ADR 0049：`docs/adr/0049-guidance-trim-and-recall-card.md`（`de92e51`，14:08）和 `docs/adr/0049-pi-style-dream-view-transcript.md`（`3d3d186`，同日 14:37）。`scripts/check-acceptance-links.mjs` 只读最高版本的 scope 文档和 ADR，而且只查测试路径。`scripts/check-english.mjs` 只管 `src`、`skills`、`scripts` | 缺口；即清单 C 组第 8 条，范围已收窄，因为 `test/unit/config-schema.test.ts` 已经把 schema 和解析器绑在一起 | 1 |
| 3 | 四处原地覆盖条目文件；写到一半崩溃会留下截断的文件 | `src/entry-store.ts:283`（写入）、`src/domain-store.ts:229`（旧格式转换）、`src/bundle-transaction.ts:749` 和 `src/bundle-transaction.ts:761`（`restoreSnapshots`，提案包的回滚） | 缺口；清单 A 组第 1 条 | 2 |
| 4 | 「先写临时文件再改名」在 17 处各写各的，用了两种改名调用 | 用普通 `rename` 的：`src/bundle-store.ts:648-649`、`src/capture-store.ts:526-527`、`src/config-writer.ts:480-481`、`src/dream.ts:2331-2333`、`src/provisional-store.ts:277-278`、`src/provenance.ts:171-172`、`src/quarantine.ts:192-193`、`src/review-store.ts:816-817`、`src/usage.ts:134-135`。用 `renameWithRetry` 的：`src/dream-activity.ts:100`、`src/dream-coordinator.ts:167`、`src/dream-coordinator.ts:235`、`src/dream-coordinator.ts:288`、`src/dream-nightly.ts:404`、`src/dream-session-end.ts:103`、`src/dream-state.ts:365`、`src/dream-state.ts:472` | 缺口 | 2 |
| 5 | 四套锁机制；两个通用锁只按时间判残留，持有期间从不续期 | `src/store.ts` 的 `withLock()` 建锁文件（`LOCK_WAIT_MS = 2_000`、`LOCK_STALE_MS = 10_000`），调用方有 `src/entry-store.ts`、`src/review-store.ts:563`、`src/provenance.ts`、`src/usage.ts`、`src/changes.ts`、`src/bundle-store.ts`、`src/bundle-transaction.ts`、`src/config-writer.ts`。`src/file-lock.ts` 的 `withFileLock()` 建锁目录（2 秒超时、5 秒判残留），调用方有 `src/dream-activity.ts`、`src/dream-coordinator.ts`、`src/dream-nightly.ts`、`src/dream-session-end.ts`、`src/work-mode-feedback.ts`。`src/capture-store.ts:1155` 和 `src/capture-store.ts:1236` 另有两个独占创建的锁（dream 锁每 30 秒续期，超过 `CAPTURE_LOCK_STALE_MS = 600_000` 才算残留）。`src/provisional-store.ts:158` 用 `flag: "wx"` 自带一把锁。在两个通用锁里，等待方会删掉任何超过残留窗口的锁，而先来的持有者结束时又会删掉等待方的锁 | 缺口；ADR-0009 为单个文件定了 2 秒和 10 秒的规则；清单 C 组第 6 条 | 2 |
| 6 | 扩展入口是一个 1,946 行的闭包 | `piDualMemExtension` 占 `src/index.ts:188-2133`：12 个 `pi.on` 处理器在 `src/index.ts:1442` 到 `src/index.ts:1775` 之间，8 次 `pi.registerTool` 在 `src/index.ts:1807-1843`，一个 1 秒定时器在 `src/index.ts:618`，还有 dream 运行时、三个触发入口，以及从 `src/index.ts:1843` 之后到结尾的手动 dream 启动 | 维护成本；没有 ADR 要求这个形状 | 3 |
| 7 | leader 判断抄了十遍，结尾有两种 | `coordinator` 为空或 `!coordinator.isLeader()` 出现在 `src/index.ts:711`、`717`、`729`、`759`、`805`、`919`、`956`、`1202`、`1270`、`1303`；805 和 919 两处抛错，其余静默返回 | 维护成本 | 3 |
| 8 | 会话开着就每秒轮询一次共享 dream 状态，不管是不是 leader | `pollSharedDreamState` 在 `src/index.ts:596-609`；`src/index.ts:618` 的定时器用 `dreamStatePollMs ?? 1_000` | 清单 C 组第 4 条 | 4 |
| 9 | 每一轮都从各个库重建状态 | `before_agent_start`（`src/index.ts:1598-1683`）调 `refreshStatus`，后者调 `buildStatus`（`src/index.ts:580`、`src/index.ts:2167`）。清单的 C1（capture 计数）和 C3（embedding）这里没有重新量 | 清单 C 组第 1 到 3 条 | 4，先量再改 |
| 10 | 六个文件超过 1,600 行 | `src/dream.ts` 2,553；`src/index.ts` 2,277；`src/dream-tools.ts` 2,104；`src/commands/memory.ts` 2,002；`src/ui/pending-panel.ts` 1,639；`src/ui/config-panel.ts` 1,621。它们承载的功能都是定过的（ADR-0026 到 ADR-0063） | 已定的代价；只有拆不拆还没定 | 5；`src/dream.ts` 已拆分（ADR-0077），`src/commands/memory.ts` 已拆分（ADR-0087），其余暂缓 |

## 本计划保留的决定

- dream 提案只能经过人工确认才进记忆（ADR-0026、ADR-0027、ADR-0038、ADR-0040）。评审代码的体量是这个决定的代价。
- 条目索引注入提示词。只会裁掉共享域的条目，而且裁了会说：`src/injection-budget.ts:6`、`:112`、`:132` 输出条数标记和一行警告；profile、global、self 的条目从不裁（ADR-0007、ADR-0011）。
- 条目文件没有备份副本；历史靠 `changes.jsonl` 和 `/dual-mem undo`（ADR-0009，2026-12-18 修订）。
- 召回是选装的，已确认记忆的召回默认是零（ADR-0046、ADR-0054）。
- 写入策略默认是 `global: "auto"`、`domain: "auto"`、`profile: "confirm"`（`src/config.ts:990`，ADR-0010）。

## 范围

做的：

| 阶段 | 交付物 | 为什么做 |
| --- | --- | --- |
| 1 | Windows 上能通过的提交前检查；ADR 编号和文档配对检查 | 一直红的检查，对后面每个阶段都没有保护作用 |
| 2 | 一个原子写助手、一个锁原语；存储布局不变 | 唯一会丢数据的几条发现 |
| 3 | 入口拆成装配、状态、共享状态、触发四块；一个 leader 判断 | 纯重构；让阶段 4、5 更便宜 |
| 4 | 轮询退避，再按实测修每轮读取 | 空闲成本 |
| 5 | `src/dream.ts` 的拆分已落地（ADR-0077），`src/commands/memory.ts` 的拆分已落地（ADR-0087）；其余 `src/dream-tools.ts`、`src/ui/pending-panel.ts`、`src/ui/config-panel.ts` 的拆分仍暂缓 | 只有别的改动非动那个文件时才做 |

不做的，附原因：

| 不在本计划里 | 原因 |
| --- | --- |
| 改写入策略、评审流程或注入模型 | 已定：ADR-0010、ADR-0027、ADR-0038、ADR-0046、ADR-0054 |
| 落盘的索引或数据库 | ADR-0016：索引由条目文件推导 |
| Syncthing 冲突副本和同名条目收敛 | 清单 A 组第 2 条；需要单独设计 |
| 清单 B 组和 D 组的新功能 | 不是重构 |

暂缓的，附解锁条件：

| 暂缓项 | 什么时候解锁 |
| --- | --- |
| 拆 `src/dream-tools.ts`、`src/ui/pending-panel.ts`、`src/ui/config-panel.ts`（`src/dream.ts` 的拆分已在 ADR-0077 落地，`src/commands/memory.ts` 的拆分已在 ADR-0087 落地） | 已排期的改动正好要动那个文件 |
| 清单 C 组第 1、3 条 | 阶段 4 的实测显示成本确实存在 |
| 测试夹具去重（清单 C 组第 8 条说有 928 个用例） | 有脚本能复现这个数字 |
| 用文件监听代替轮询 | 阶段 4 的退避被证明不够 |

## 删除测试

| 模块 | 删掉会怎样 | 结论 |
| --- | --- | --- |
| `src/store.ts` 的 `withLock()` | 加锁逻辑搬进 `src/entry-store.ts` 和 `src/review-store.ts` | 名副其实，但和 `src/file-lock.ts` 重复；阶段 2 合并 |
| `src/file-lock.ts` 的 `withFileLock()` 和 `renameWithRetry()` | Windows 瞬时错误的重试在每个 dream 存储里重新出现 | 名副其实；成为唯一的锁和写入模块 |
| `src/store.ts` 的 `MemoryFailure`、`MemoryUnavailableError`、`MemoryLockTimeoutError` | 每个存储自己发明错误形状 | 原样保留 |
| 发现 7 里十处 leader 判断 | 每个会话而不只是 leader 都会去启动 dream | 判断保留，阶段 3 抽成一个函数 |
| `src/index.ts:618` 的 1 秒定时器 | 面板不再显示别的会话的 dream | 轮询保留，阶段 4 加退避 |

## 阶段 1 — 让检查能变绿

流程的正确性排第一：这个阶段落地之前，后面的阶段在这台机器上都没有可用的提交前检查。

| 步骤 | 改动 | 怎么算落地 |
| --- | --- | --- |
| 1.1 | 在 `test/support/` 加一个软链接能力探针；探针失败时，`test/unit/capture-clean.test.ts` 里那 4 个软链接用例带着原因跳过，做法和第 393 行已有的权限用例一样 | 这台机器上 `npm run verify` 退出码为 0；那 4 个用例显示 skipped |
| 1.2 | `scripts/check-acceptance-links.mjs` 遇到重复的 ADR 编号就失败；在 `test/unit/acceptance-links.test.ts` 加用例 | 有重复时用例失败，在 `main` 上通过 |
| 1.3 | 同一个脚本在 `docs/<name>.md` 和 `docs/<name>.zh-CN.md` 的 `##` 标题数量不一致时失败；两份 README 同样检查；在同一个测试里加用例 | 同上 |
| 1.4 | `docs/adr/0049-pi-style-dream-view-transcript.md`（后提交的那个）在文件名和标题行改用下一个空号；今天没有别的文件引用这两个编号 | `grep -rn "ADR-0049" docs src skills scripts` 只剩一个文件 |

验收：

| 行为 | 证明 |
| --- | --- |
| Windows 上没有软链接权限时 `npm run verify` 也能通过 | 这台机器上的一次运行 |
| 平台允许软链接的地方，这些用例照样运行 | 该提交的 CI 运行 |
| ADR 编号重复或文档配对不平会让她 `npm run check:docs` 失败 | `test/unit/acceptance-links.test.ts` |

阶段 1 已落地：`6bcce23`（软链接能力探针；平台拒绝软链接时 `test/unit/capture-clean.test.ts` 里那 4 个软链接用例带着原因跳过）、`b0fbd57`（ADR 0049 改号为 0064）、`90046b7`（`npm run check:docs` 加 ADR 编号和双语标题配对检查）。

## 阶段 2 — 一条写入路径

先要记录的决定，写成新 ADR（下一个空号，今天是 0064，在步骤 1.4 之后）：

- 所有覆盖写都走同一个助手 `atomicWrite(path, content)`：先在目标目录写临时文件，再用 `renameWithRetry` 改名到目标。追加式日志（`changes.jsonl`、`debug.log`、`feedback/work-mode.jsonl`）照旧追加。
- 所有临界区共用一个锁原语。锁带持有者令牌。等待方只能接管超过残留窗口的锁。持有者在工作期间给锁续期，或者声明一个比最坏情况更长的残留窗口。`finally` 只在令牌是自己的时候才删锁。
- 磁盘上的锁路径保持不变，两个插件版本共用一个数据目录时仍能互斥。哪些路径是文件、哪些是目录，写进 ADR。
- 被否决的：按 pid 判活（不可移植，pid 会复用）；完全不允许接管残留锁（崩溃的持有者会挡住之后所有写入）；操作系统文件锁（Node 没有内置，`dependencies` 会多一个包）。

| 步骤 | 改动 | 怎么算落地 |
| --- | --- | --- |
| 2.1 | 在 `src/file-lock.ts` 加 `atomicWrite`；把发现 3 的四处原地覆盖换掉 | `test/unit/entry-store.test.ts`、`test/unit/domain-store.test.ts`、`test/unit/bundle-transaction.test.ts` |
| 2.2 | 把发现 4 的 17 处手写点改到 `atomicWrite` 上 | 各存储的单元测试不改且全绿 |
| 2.3 | `withLock()` 变成一薄层调用，路径、2 秒等待和 `MemoryLockTimeoutError` 都不变；今天只有 `test/unit/pending-bundles.test.ts` 测了 `E_LOCK_TIMEOUT`，所以每个存储家族补一个用例 | `test/unit/file-lock.test.ts`、`test/unit/pending-bundles.test.ts` |
| 2.4 | 在唯一的原语里加持有者令牌、续期和核对令牌再删 | `test/unit/file-lock.test.ts` 的新用例 |
| 2.5 | 重写 `docs/persistence-architecture.md` 及中文版的「Read, write, and corruption behavior」一节 | 只改措辞；路径不变 |

阶段 2 已落地：记录在 [ADR-0065](adr/0065-one-write-path-and-owner-token-lock.md)。

之前：

```
写入、删除、确认、回滚、迁移
  |- EntryStore.upsert ---------- withLock（锁文件）--- writeFile(target)              entry-store.ts:283
  |- 提案包回滚 ----------------- restoreSnapshots ------ writeFile(target)              bundle-transaction.ts:749, 761
  |- 旧格式转换 ----------------- writeFile(target)                                   domain-store.ts:229
  |- review、usage、provenance … 临时文件 + rename               （9 处，普通 rename）
  |- dream 状态存储 -------------- withFileLock（锁目录）-- 临时文件 + renameWithRetry   （8 处）
```

之后：

```
所有覆盖写 ------------------- atomicWrite(path, content) --- 临时文件 + renameWithRetry
所有临界区 ------------------- withLock(path, work) --------- 持有者令牌、续期、核对令牌再删
```

验收：

| 行为 | 证明 |
| --- | --- |
| 改名之前或之中失败的替换，留下的旧文件完整且有效 | `test/unit/file-lock.test.ts`，新用例注入会失败的 `rename` |
| 先来的持有者待得比残留窗口还久时，等待方进不来 | `test/unit/file-lock.test.ts`，新用例让持有者续期 |
| 崩溃的持有者留下的锁在残留窗口后被接管；持有者从不删令牌不属于己的锁 | `test/unit/file-lock.test.ts`，两个新用例 |
| 等锁超时的写入仍报 `E_LOCK_TIMEOUT`，文案与 ADR-0009 一致 | 每个存储家族一个新用例 |
| 回滚后的提案包让每个恢复的文件都有效 | `test/unit/bundle-transaction.test.ts` |
| 文件名、目录、锁路径都不变 | `docs/persistence-architecture.md` 的差异只动措辞 |

风险：步骤 2.3 和 2.4 改变同一数据目录上两个会话相遇的方式。放在同一次发布里。在那之前，缺口按文档所述继续存在。

## 阶段 3 — 更小的入口

纯重构。行为、对外注册的名字和 `ExtensionOptions` 都不变。

规则：

- 工厂函数只负责构建和注册。`session_start` 之前不跑任何动作方法（`pi.getSettings()`、`pi.appendEntry`、`pi.setActiveTools`、`ctx.ui.setStatus`）。2026-12-12 那次加载失败就出在一次这样的调用上，由 `test/integration/loader.test.ts` 守着。
- `ExtensionOptions`（`src/index.ts` 里 13 个 readonly 字段）原样保留；它是每个集成测试经由 `test/support/fake-pi.ts` 使用的接缝。
- `src/` 下的平铺模块，沿用仓库现在的做法。不新增目录。

目标形状；名字是提议，行号范围是约数：

```
之前：src/index.ts，2,277 行                       之后
  一个闭包                  188-2133
    装配                    188-246
    capture、快照、状态      247-595
    轮询、写队列             596-762            src/shared-dream-state.ts  缓存、收尾、写队列、轮询
    dream 运行时             797-865            src/dream-runtime.ts       openDreamRuntime 和持久化运行时
    触发器、协调器            866-1441           src/dream-triggers.ts      requireLeader()、三个触发入口、
                                                                          手动 dream 启动、会话结束接线
    12 个钩子                1442-1800
    8 个工具                 1807-1843           src/index.ts               按配置构建、注册钩子和工具；
                                                                          约 300 行
    手动 dream               1844-2133
  纯函数助手                 2135-2277           src/status.ts              buildStatus 和样式，原样搬出
```

| 步骤 | 改动 | 怎么算落地 |
| --- | --- | --- |
| 3.1 | 把纯函数助手（`configSnapshot`、`buildStatus`、`formatCaptureDetail`、`styleUsage`、`styleCount`、`stylePending`、`renderDomainBadges`、`DOMAIN_BADGE_COLORS`）原样搬出 | `npm run check`；集成测试全绿 |
| 3.2 | 把共享状态（缓存、`settleLoadedSharedState`、`enqueueActiveState`、写队列、轮询）抽成工厂创建的一个对象 | 集成测试全绿；`test/support/fake-pi.ts` 不动 |
| 3.3 | 抽出 dream 运行时和触发器；十处 leader 判断换成一个 `requireLeader()`，抛原来的文案 | 一个新单元测试：租约丢失时只从一个地方出一条消息 |
| 3.4 | 工厂函数只留构建和注册 | `test/integration/loader.test.ts` 不改且全绿 |

验收：

| 行为 | 证明 |
| --- | --- |
| 真实的 pi 加载器加载扩展不报错 | `test/integration/loader.test.ts`，不改 |
| 每个集成测试都通过，`test/support/fake-pi.ts` 一行不改 | `npm run test:integration` |
| leader 判断只存在一次 | `grep -c "isLeader()" src/index.ts` 输出 0；闸门测试通过 |
| 8 个 `dual_mem_*` 工具、提示词 section、`/dual-mem` 及其子命令名字不变 | `test/integration/loader.test.ts`、`test/integration/command.test.ts`；可选：`node scripts/probe-wire.mjs` 前后摘要一致 |
| 本阶段的模块没有一个超过 1,000 行 | 新文件的 `wc -l`，写进交接 |

阶段 3 已落地：`dbf8d50`（步骤 3.1，`src/status.ts`）、`f939fc7`（步骤 3.2，`src/shared-dream-state.ts`）、`4fdd27c`（步骤 3.3，`src/dream-runtime.ts` 和 `src/dream-triggers.ts`）；记录在 `docs/handoff-2026-12-23-phase3.md`。

## 阶段 4 — 空闲成本

先量，只改量出来的东西。要记录的决定：轮询节奏决定面板多快显示别的会话的 dream，ADR-0032 和 ADR-0036 定着现在的承诺，所以节奏写一份简短 ADR。

| 步骤 | 改动 | 怎么算落地 |
| --- | --- | --- |
| 4.1 | 借助现有的 `debug` 跟踪，数出空闲每分钟和每一轮的文件读取次数 | 数字先写进 ADR，再改代码 |
| 4.2 | 轮询退避：dream 活跃或有请求待处理时 1 秒；共享状态空闲时翻倍，上限 60 秒；`agent_settled` 和 leader 变化时立即轮询一次 | 新的 `test/unit/shared-state-poll.test.ts`，用假定时器 |
| 4.3 | 只有 4.1 显示有成本才做：让 `buildStatus` 复用本轮已建的快照；然后是清单 C 组第 1、3 条 | 每个改动一个测试；前后数字写进 ADR |

验收：

| 行为 | 证明 |
| --- | --- |
| 空闲会话在退避到上限后停止轮询 | `test/unit/shared-state-poll.test.ts` |
| dream 活跃时，别的会话的进度在一个 1 秒间隔内显示 | 同一个测试 |
| leader 变化或 `agent_settled` 触发一次立即轮询 | 同一个测试 |
| 没有前后数字的每轮改动不能落地 | ADR |

阶段 4 已落地：`9d8aef5`（步骤 4.2 轮询退避，`IDLE_POLL_CAP_MS = 60_000`；空闲读取从每分钟 60 次降到 1 次）和 `da9dfd0`（[ADR-0069](adr/0069-shared-state-poll-backoff.md)，含步骤 4.1 的数字和跳过步骤 4.3 的理由）；记录在 `docs/handoff-2026-12-23-phase4.md`。

## 阶段 5 — 暂缓的拆分

其余文件不排期。发现 10 列了那六个文件；范围表给了解锁条件。第一刀已落地：`src/dream.ts` 拆成提示词（`src/dream-prompt.ts`）、校验（`src/dream-validation.ts`）、日志（`src/dream-journal.ts`）和运行（`src/dream-run.ts`），不保留兼容 barrel，记录在 [ADR-0077](adr/0077-dream-module-split.md)。第二刀已落地：`src/commands/memory.ts` 变成薄分发器，加上 `src/commands/` 下的语法、补全、格式化、库加载和各组处理器模块，记录在 [ADR-0087](adr/0087-command-module-split.md)。下一刀仍是 `src/dream-tools.ts` 以及两个 UI 面板。纯搬动，证明方式同阶段 3。

## 顺序

- 阶段 1 先做：它恢复后面每个阶段都要靠的提交前检查。
- 阶段 2 其次：唯一会堵上丢数据缺口的阶段。
- 阶段 3 排在阶段 2 之后：纯重构；步骤 3.2 落地后步骤 4.2 就可以开始。
- 阶段 4 是排期的几个里最后一个。
- 阶段 5 不单独做。

## 风险

- 阶段 2 发布期间，两个插件版本共用一个数据目录：锁路径不变，步骤 2.3 和 2.4 一起发。
- Windows 可能拒绝把文件改名到正被打开的文件上；`renameWithRetry` 已经对 `EPERM`、`EACCES`、`EBUSY` 重试（`src/file-lock.ts` 的 `TRANSIENT_FS_RETRY_CODES`），那四个新位置用上助手就自带了。
- 证据会过期：每个阶段开头都重读一遍引用的行。

## 待定问题

| # | 问题 | 结论 |
| --- | --- | --- |
| 1 | 哪些阶段放行 | 阶段 1 到 4 于 2026-12-23 获批并落地；阶段 5 没有排期 |
| 2 | 阶段 2 的锁：带续期的持有者令牌（提议），还是只把残留窗口调长（更省，但超过窗口仍不安全） | 带心跳的持有者令牌，加上核对令牌的残留锁接管（ADR-0065） |
| 3 | 阶段 5 到底要不要做 | 不排期；保持「不单独做」 |
