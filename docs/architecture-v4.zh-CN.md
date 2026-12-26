# pi-dual-mem 架构重构方案（v4 融合方案）

状态：2026-12-26 架构师提案，等老板拍板后按阶段执行。基线：`main` @ `61f8a11`；所有数字都在该提交上实测，命令写在证据后。

## 现状盘点

- `src/`：144 个 TS 文件，46,758 行。12-23 的方案基线 `13fec1c` 是 90 个文件、38,852 行；3 天内文件 +54、行数 +7.9k。
- 目录依赖有 26 个循环（脚本扫全量 `src/**/*.ts` 的静态 import）：
  - 21 个在 dream 工具簇：`dream-prompt.ts` ↔ `dream/tool-catalog.ts` ↔ `dream/toolbox.ts` ↔ `finishing.ts` / `investigation.ts` / `proposals.ts` / `validation.ts` / `tool-state.ts` / `dream-validation.ts` / `dream-run.ts`。
  - 3 个在 `dream-runtime.ts` ↔ `dream-triggers.ts` ↔ `dream-dispatch.ts` ↔ `dream-session-end.ts`。
  - 1 个 `dream-view.ts` ↔ `dream-view-projection.ts`；1 个 `config.ts` ↔ `domain-detectors.ts`。
- `src/config.ts` 被 45 个模块 import（全仓第一）。配置字段目录 `src/config-catalog.ts` 40 项，schema 12 个顶层分组，面板模型 `src/ui/config-panel-model.ts` 1,020 行。
- 宿主（`src/tools`、`src/commands`、`src/ui`）直接接存储模块的边有 48 条：`entry-store`、`review-store`、`domain-stores`、`provenance`、`usage`、`changes`、`quarantine`、`capture-store`、`config-writer`。
- 超过 800 行的文件 11 个：`pending-panel.ts` 1,667、`bundle-transaction.ts` 1,523、`review-store.ts` 1,505、`dream-run.ts` 1,322、`dream-view-transcript.ts` 1,206、`config.ts` 1,043、`memory-panel.ts` 1,030、`config-panel-model.ts` 1,019、`pending-queue.ts` 1,007、`capture-store.ts` 996、`index.ts` 981。
- 注册面：9 个 `dual_mem_*` 工具 + 21 个 `dream_*` 工具 + 20 来个 `/dual-mem` 子命令 + 4 个 skill + 4 个面板/挂件；UI 共 9,243 行。
- 待确认/提案这一个概念散在 9 个模块里：`pending.ts`、`pending-queue.ts`、`pending-review.ts`、`pending-bundles.ts`、`pending-reconcile.ts`、`review-store.ts`、`bundle-store.ts`、`bundle-transaction.ts`、`provisional-store.ts`。磁盘上同时存在三代形状：v1 `provisional/<key>/active`、v2 `provisional/<key>/bundles`、v3 `ReviewItem`（`reviews/<key>/`）；`pending-queue.ts` 读的时候三代合并。`bundle-store.ts` 和 `provisional-store.ts` 的旧读路径仅为迁移和迁移前只读界面保留。
- 持久化文件家族约 25 个（`docs/persistence-architecture.md`），分散在 20 来个模块里各自写盘；统一写盘和锁（ADR-0065）只统一了底层函数，没统一"谁写哪个文件"。

## 根因

- 没有应用层（service）。工具、命令、UI 面板、dream 工具各自组合存储模块，同一个操作（列出、读取、写入、确认）在不同宿主里各写一遍。唯一的共享写路径 `src/entry-write.ts` 只管条目 upsert/delete；读、待确认、配置、dream 提案都没有共享入口。修一处漏三处，用户看到的就是"不靠谱、像个玩具"。
- 数据结构有代际。待确认一个概念三代并存，读路径合并三代；旧模块和旧分支（`pending-bundles.ts`、`pending-reconcile.ts` 旧支路、`pending-queue.ts` 三代转换）都还在编译和测试里。改一个字段要同时照顾三代，复杂度是乘出来的。
- 常量文件和提示词/工具箱缠在一起。`src/dream-prompt.ts` 既导出 `DREAM_TOOL_NAMES`、`DREAM_PROPOSAL_TOOL_NAMES`、`DREAM_MAX_REPORT_CHARS`、`DREAM_MAX_REASON_CHARS` 这些契约常量，又 import 工具箱和运行输入类型，导致 21 个循环全绕它转。dream 是 12-25 修复提交最密集的区域，不是偶然。
- 配置是全局枢纽。45 个模块 import 整份 `config.ts`，改一个键要动 `config.ts`、`config-catalog.ts`、`config-panel-model.ts`、`pi-dual-mem.schema.json` 和文档；这四处靠测试互相钉，但结构上是一份事实四处抄。
- 闸门不管结构。`npm run verify` 查类型、lint、英文、文档、命令引用、测试，但不查循环依赖、层序、宿主直连存储、单文件大小。所以 12-25 那批重构（ADR-0065 到 0101）单看每一步都对，合起来循环从 0 涨到 26、文件从 90 涨到 144。

## 目标模块划分

依赖方向只准向下，四层加一层端口；`npm run verify` 里用脚本钉住。

| 层 | 目录 | 职责 | 允许依赖 |
| --- | --- | --- | --- |
| kernel | `src/kernel/` | 纯值与规则：分类/作用域常量、条目名规范化、条目写入规则、容量、内容安全、展示文本、错误码与 `MemoryResult` | 无本地依赖 |
| store | `src/store/` | 每个持久化产物唯一属主：`file-lock.ts`（唯一写盘/锁入口）、`entry-file.ts`、`entry-store.ts`、`config-store.ts`、`review-store.ts`、`bundle-transaction.ts`、`capture-store.ts`、`sidecar.ts`（provenance/usage/changes/quarantine）、`project-sidecar.ts`、`dream-state.ts`、`session-state.ts` | kernel |
| service | `src/service/` | 应用层：`memory-service.ts`、`pending-service.ts`、`dream-service.ts`、`config-service.ts`、`injection-service.ts`、`recall-service.ts` | kernel、store、端口接口 |
| host | `src/tools/`、`src/commands/`、`src/ui/`、`src/dream-tools/`、`src/index.ts` | 只做参数映射、返回文案、面板渲染、装配 | kernel、service |
| ports | `src/ports/` | 外部适配器：pi-durable 会话端口、语义检索外部命令、域检测器加载；接口由 service 定义 | kernel |

硬规则：host 不 import store（今天 48 条要清零）；任意两层不许出现向上 import；全仓 0 循环。

## 目标接口

- 所有 service 方法返回 `MemoryResult<T>`（`MemoryFailureCode` + 失败信息），宿主只做文案映射，不再各自判断错误。
- `MemoryService`：`list(query)`、`read(target)`、`search(query)`、`upsert(input)`、`delete(target)`、`move(input)`、`listLibraries()`。工具、命令、recall、dream 读路径全部走它；它们不再 import `entry-store`/`domain-stores`/`provenance`/`usage`。
- `PendingService`：`list(scope)`、`confirm(id)`、`reject(id, feedback)`、`reconcile()`。待确认面板、`/dual-mem pending`、`dual_mem_list_pending` 三个入口只调它；锁、基线检查、事务回滚收在它背后。
- `DreamContract`（新叶模块 `src/dream/contract.ts`）：工具名清单、参数上限、`DREAM_MAX_*` 常量、工具参数 schema。`dream-prompt.ts` 和 `src/dream/tool-*.ts` 都只向下 import 它，不再互看。
- `planDreamTrigger(state, event)`：纯函数，放在 `src/dream/trigger-planner.ts`；runtime 调它，它不 import runtime。`dream-runtime`/`dream-triggers`/`dream-dispatch`/`dream-session-end` 之间的 3 个循环随此消失。
- 存储契约：一个存储模块只管一个落盘产物，方法显式收配置切片（不 import 全局 `config.ts`），写盘只能调 `atomicWrite`，加锁只能调 `acquireOwnerLock`（都在 `src/store/file-lock.ts`）。
- `ConfigService`：`catalog()`（唯一字段事实源）、`load(agentDir, projectDir)`、`update(patch)`（含校验与写盘）。

## 目标数据结构

- 条目格式不动：`entries/<slug>.md`，frontmatter + 正文，由 `entry-file.ts` 独占解析（ADR-0016）。
- 待确认/提案只留一个模型：`ReviewItem` v2（ADR-0094）。开关：一次性迁移把 v1/v2 旧文件转成 ReviewItem，迁完即删旧文件和旧读路径；`provisional-store.ts`、`bundle-store.ts` 的 legacy reader、`pending-bundles.ts`、`pending-reconcile.ts` 的旧支路、`pending-queue.ts` 的三代合并一起删。待确认家族 9 个模块降到 4 个：`review-store.ts`（存）、`bundle-transaction.ts`（确认/拒绝/回滚）、`pending-queue.ts`（只读视图）、`pending-service.ts`（生命周期）。
- 每个持久化 JSON 带 `schemaVersion`；迁移集中登记在一张表里，一次一个版本，迁移提交内删旧读路径。禁止"同一记录两种形状同时读"。
- 旁路数据（provenance、usage、changes、quarantine）：追加/尽力写，永不阻塞主写入（保持现有语义），归一个 `sidecar.ts` 属主；不引入第二次写路径。
- 配置：`config-catalog.ts` 是唯一字段事实源；`pi-dual-mem.schema.json`、解析默认值、面板模型、测试都从它派生或钉住它；消费方只拿自己那一段已解析配置。`config.ts` 缩成"类型 + parse/resolve"。
- 新增 `docs/data-model.md`：一张表列清每个落盘产物 → 属主模块 → schemaVersion → 保留/清理策略；`persistence-architecture.md` 保留为它的展开说明。

## 把关规则（进 verify，不靠记性）

- `scripts/check-architecture.mjs` 加入 `npm run verify`，基线写进 `.architecture-baseline.json`，只许降不许升：
  - 循环依赖数 ≤ 0（当前 26）。
  - host → store 的 import 边 = 0（当前 48）。
  - 层序违规 = 0（四层单向）。
  - 单文件 > 800 行 = 0（当前 11 个进白名单，只出不进）。
  - 写盘/加锁调用只允许出现在 `src/store/file-lock.ts`（目前还有散点，随各阶段收）。
- 写进 `AGENTS.md` 的红线：
  - 新落盘产物、新工具、新命令、新配置键、新跨层模块，先写 ADR；ADR 必须写明删掉哪条旧路径，不写不批。
  - 同一记录不许第二种形状；换形状就一次性迁移并当场删旧读者，不保留"以防万一"的兼容分支。
  - 不新增锁/写盘实现，一律用 `file-lock.ts`。
  - 一个落盘产物只有一个写属主模块。

## 演进路线

每个阶段单独交付、单独验收，前一个合入再开下一个（验收块制）。

| 阶段 | 做什么 | 验收数字 |
| --- | --- | --- |
| P0 立闸 | 加 `check-architecture.mjs` 与基线；红线写进 `AGENTS.md` | `npm run verify` 绿；基线记录 26 循环 / 48 条 host→store / 11 个大文件 |
| P1 拆 dream 循环 | 新增 `dream/contract.ts`、`trigger-planner.ts`；改 import 方向，不改行为 | 循环 26 → 2（只剩 `config`↔`domain-detectors`、`dream-view`↔`projection`）；单测与集成测试一行不改全绿 |
| P2 清数据代际 | 一次性迁移到 ReviewItem，删 v1/v2 读路径与模块；补迁移单测 | 待确认模块 9 → 4；循环 2 → 0；全仓 0 循环 |
| P3 立 service 层 | 依次收 `memory-service`、`pending-service`、`config-service`；工具/命令/UI/dream 工具改调 service | host → store 边 48 → 0；同一操作只有一个实现 |
| P4 配置单一源 | catalog 派生 schema/解析/面板；`config.ts` 拆成类型 + parse/resolve | `config.ts` 扇入 45 → 只留 service 边界；改一个键只动 catalog 一处 |
| P5 砍功能面 | 按"是否记忆内核"分留/降级/砍；产品经理的缺陷清单出来后排优先级 | 架构师出判据清单，老板逐项拍板 |

建议今天先落 P0 + P1：不碰行为，只加闸和拆环，风险最低，且立刻止住"越改越烂"。

## 需要老板拍板

- P2 的一次性迁移会改写旧格式文件（v1 provisional、v2 bundle）成 ReviewItem，并删除旧文件；涉及删除用户数据，需明确点头才做。
- P5 砍功能面清单：哪些工具/命令/面板降级或移除，要给产品经理的缺陷清单一起看；架构师先出判据，不动刀。
- 新 ADR 编号从 0102 起；P0–P4 每个阶段开工前各写一篇 ADR 记录接口和被删路径。

## 不动的决定

- 条目不带备份副本，历史靠 `changes.jsonl` + `/dual-mem undo`（ADR-0009）。
- 索引从条目文件派生，不设数据库或存储索引（ADR-0016）。
- 写入策略默认值 `global: auto`、`domain: auto`、`profile: confirm`（ADR-0010）。
- dream 提案必须走人工审核（ADR-0026、0027、0038、0040）。
- 注入只丢共享域条目且明说（ADR-0007、0011）；画像/全局/自身域永不丢。
- recall 默认关闭、确认默认零（ADR-0046、0054）。
- 一条写盘路径 + owner token 锁（ADR-0065、0080）；ReviewStore 是唯一审核存储（ADR-0094）；配置目录对照 schema（ADR-0082）。
