# pi-dual-mem 阶段 0–2 技术方案（架构师）

依据：`docs/product-direction-2026-12-26.md`（提交 `2f476db`）、`docs/product-backlog.md`、issue #94 #95。基线 `main` @ `10ee30c`，文中行号与数字都在该提交上核对过。

总原则（每个 ticket 都按它验收）：

- Markdown 是唯一真相，索引/缓存全是可以删掉重建的派生层。
- 冲突、截断、跳过一律显式成状态，不静默挑一个。
- 不加「以防万一」的开关；配置键能不加就不加。
- 每个 ticket 都可以单独合并、单独回退，不改别人的文件。
- 需要新决策的 ticket 同时补 ADR，编号从 **0105** 开始往下排，派单时直接写死编号避免撞号。

## 阶段 0：止血 + 首版

### T0-1 profile 的 `writePolicy.confirm` 名实相符（ADR-0105）

现状证据：`src/config-catalog.ts:597-603` 默认值写 `confirm`，枚举允许 `auto/confirm/off`；但 `src/tools/upsert.ts:258` 硬把 `confirm` 改写成 `auto`；`src/dream-prompt.ts:329` 对 profile 文档包同样是直接落盘。

设计（推荐做法：把 `confirm` 做成真确认，和产品总监倾向一致）：

- 删掉 `src/tools/upsert.ts:258` 的那行改写；`src/pending.ts:34` 的 `MemoryScope` 已经包含 `profile`，走现成的 `pendingWrites.add`（`src/tools/upsert.ts:305-323`）即可，确认后再执行，校验/容量/变更日志与直接写走同一条路。
- dream 产出的 profile 文档包在 `writePolicy.profile=confirm` 时也必须进 pending，不再直接应用（改动点在 `src/dream-prompt.ts` 的 profile 说明与 dream 收尾落盘路径）。
- `off` 行为不变：直接拒绝。
- 用户配置里已有的 `confirm` 立刻生效，不需要迁移。

若老板拍板「删掉 confirm 选项」：改 `src/config-catalog.ts` 的 profile 枚举与默认值（`auto`）加配置校验告警（现有值 `confirm` → 用 `auto` 并警告一行），面板与 README 写明「画像恒直接应用，只有 off 能拦」。这条路径更小，但要在面板里把话说清楚。

验收（两条路径通用）：单测断言「配置值 = 实际行为」——`confirm` 时 upsert profile 返回 pendingId、store 内容未变，确认后才写入；`auto` 直接写；`off` 拒绝且不写。schema、面板、README 三处文字与代码一致。

### T0-2 Syncthing 冲突副本来显式合并（issue #95，ADR-0106）

现状证据：`src/host-file.ts:34` 的 `isSyncConflictName` 出现在 `src/review-store.ts:680,1238`、`src/bundle-store.ts:404`、`src/entry-store.ts:346`，冲突副本被直接跳过。

设计：新增一个共用模块 `src/store/sync-conflict.ts`，四个 store 都不再各自判断。

- 文件名解析：`parseConflictName(name)` 识别 Syncthing 形如 `<原名>.sync-conflict-YYYYMMDD-HHMMSS-<host>.json|md`，返回 `{ originalName, at, host }`。
- 扫描：`scanConflictCopies(dir, ext)` 按原文件分组，返回 `{ originalPath, copies: string[] }`。
- 合并协议（一个泛型函数，各 store 只提供比对器）：
  - `identical`：两份的决定完全相同 → 删副本。
  - `merged`：结果一致但元数据不同（如 `by` 或 `revision` 不同，见 #95 的两条实测样本）→ 取 `updatedAt` 新的那份写回原名，删副本，在 `decision.note` 追加一行 `merged <副本文件名>` 留痕。
  - `conflict`：结论分叉（一边 confirmed 一边 rejected，或内容不同的条目正文）→ 两个文件都不动，该 id 进入 `conflict` 状态，在 `/dual-mem pending` 里显示为独立一行，状态栏计数 +1。
- 冲突状态不另存状态文件：每次读取时从磁盘现场推出来，天然不会跟 Syncthing 再打架。人在面板里选定一方后，把选中的内容写回原名、删掉副本；`doctor` 与 `/dual-mem conflicts` 只读列出未解决冲突。
- 条目（Markdown）不自动合并正文：内容哈希一致才删副本，不一致一律 `conflict`。

验收（照 #95 Acceptance 原文）：每个 store 一条「同名分叉合并」单测，结束后目录里 0 个 `*.sync-conflict-*`；每个 store 一条「结论分叉」单测，产出 `conflict` 状态并在面板可见；任何阶段面板都不再出现 `Unreadable review item file(s)`。

### T0-3 dream 止血（ADR-0107）

现状证据：`src/config-catalog.ts:455` 的 `dream.sessionEnd.enabled` 默认值为开；`src/dream-session-end.ts:24` 的空闲轮询 `DREAM_SESSION_END_POLL_MS = 100`；`src/dream-run-recorder.ts` 记录每次 run，但没有汇总查看入口。

设计：

- `dream.sessionEnd.enabled` 默认改 `false`；手动 `dream-run` 与 nightly 不变。
- 调用模型前加一道确定性前置判断 `shouldCallModel(input)`：本轮扫描窗口里有没有上次 run 未消费的新 capture/候选，没有就直接记一条 `skipped`（不写模型调用），失败重试复用同一个窗口不重复消费（P1-4）。
- 项目每日调用上限：`dream.dailyCallLimit`（正整数，默认 10），超限当轮跳过并在报告里写原因。
- 新增 `/dual-mem dream-stats`：读最近 7 天的 run 记录，打印调用次数、失败次数、skipped 次数、产出候选数、用到的模型。
- 空闲轮询间隔从 100ms 改成退避（1s 起，封顶 60s），真实空闲时没有无效定时器。

验收：真实数据副本跑一天，空转轮次模型调用为 0；`dream-stats` 数字与 run 目录里文件数对得上；单测覆盖「同窗口只消费一次」「上限后跳过」「退避上界」。

### T0-4 Windows CI 转绿 + 首个 release 准备（issue #94）

- 修 `test/unit/documentation-duplicates.test.ts` 与 `test/unit/eval-replay.test.ts` 在 Windows 上的路径大小写/realpath 断言。
- `.github/workflows/ci.yml` 现在只跑 `check`、`lint`、`test`，改成跑 `npm run verify`（等于把 `check:english`、`check:docs`、`check:commands` 也纳入）。
- 事实修正：README 里「无运行时依赖」与 `package.json:57` 的 `@earendil-works/pi-durable@1.10.0` 不符；版本号与升级说明一起改。
- 打 tag 与发 npm **等老板点头**，开发主管只准备 release notes 和迁移说明。

## 阶段 1：省成本 + 减打扰

### T1-1 每轮注入可见 + 硬上限（ADR-0108）

现状证据：`src/config-catalog.ts:19` `DEFAULT_INJECTION_CHAR_LIMIT = 30_000`；`src/injection.ts:29` 的 `MEMORY_GUIDANCE` 常驻（开工前先实测一次字符数，两份文档给的 3.9k 与 5,986 不一致，以实测为准）；`src/injection-budget.ts` 已在超限时截断，但用户看不到截了多少。

设计：

- 不新增预算键：`limits.injection`（字符）仍是唯一硬上限。状态里同时显示估算 token：`estimateTokens(text) = CJK 字符数 × 1 + 其他字符数 / 4`（向上取整），只用于展示。
- `src/injection.ts` 导出 `InjectionReport`：每个段落（profile / global / domains / guidance）的字符数、条目数、是否被截断、被丢掉的条目数，`totalChars`、`capChars`、`estimatedTokens`。`buildStatus` 带上它，`/dual-mem status` 与 `doctor` 各显示一行。
- 80%–100% 之间在 status/doctor 出警告；超限时 `dual_mem_upsert` 直接返回错误（`E_INJECTION_OVER_CAP`），附上占体积最大的几条，让用户自己删或调 `limits.injection`，不给强制覆盖开关。
- guidance 移到段落列表第一位（稳定前缀，利于缓存命中），长度压到 ≤ 2,000 字符；解释性文字挪进 `skills/pi-dual-mem/SKILL.md`，行为规则不能丢。

验收：status 输出含每个段落字符数与是否截断；大库时显示「truncated N entries」；注入顺序断言 `sections[0]` 是 guidance；`limits.injection` 调小后 upsert 报错且 store 未变。

### T1-2 pending 生命周期（ADR-0109）

现状证据：`src/review-store.ts` 没有过期字段，pending 已挂 8 天。

设计：

- 不新增状态文件字段：过期时间由 `createdAt + pending.expireDays` 推出来（默认 7）。加载时把过期的 pending 自动标 `withdrawn`（`by: "system"`，`reason: "expired"`），零副作用——不产生拒绝指纹，dream 不会因为「被拒过」而不再提案。
- 面板支持多选批量确认/撤回；状态栏与 `/dual-mem pending` 标题显示最老 pending 的天数。
- 过期规则只作用于 pending，不动已决定的历史记录。

验收：单测覆盖过期变 withdrawn、无拒绝指纹、零写入；状态栏出现最老 pending 天数。

## 阶段 2：检索层重做（SQLite 本机索引，ADR-0110）

三条硬规则（照 `docs/product-direction-2026-12-26.md`）：索引不进同步目录；索引坏了就重建；嵌入缓存同样只放本机并带模型名。Markdown 是唯一真相，索引里的每条结果都回到 store 读真身，索引过期也不会返回不存在的东西。

### 索引位置与生命周期

- 新模块 `src/local-index.ts`：`localIndexDir()` 在 POSIX 用 `${XDG_CACHE_HOME:-~/.cache}/pi-dual-mem`，Windows 用 `%LOCALAPPDATA%\pi-dual-mem`；文件名 `index/<sha256(realpath(dataDir)) 前 16 位>.sqlite`。绝不在 `dataDir` 下，Syncthing 看不见，不需要 `.stignore`。
- 打开时核对 `meta` 表的 `schema_version` 与 `source_root`（当前真实库路径）；打不开、校验不过、版本不符 → 连同 `-wal`/`-shm`/`-journal` 一起删掉重建。重建先写到 `index.tmp.sqlite` 再原子改名，缓存目录放一把锁文件防两个会话同时重建。
- 索引数据库 `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;`（本就是可丢的派生层）。
- 同步走增量：`files(path, mtime_ms, size, content_hash)` 表对条目目录做 diff，只重嵌改过的；目录扫描复用现有条目列表函数，`*.sync-conflict-*` 副本天然不进索引。

### 表结构（schema v1）

- `meta(key, value)`：`schema_version`、`source_root`、`built_at`。
- `entries(id, library, domain, scope, name, description, body, path, content_hash, updated_at)`。
- `entries_fts USING fts5(name, description, body, content='entries', content_rowid='rowid')`，触发器随 `entries` 增删改同步。
- `embeddings(content_hash, provider_sig, vector)`：仅在配置了 `semantic.provider` 时用；`provider_sig = sha256(command + args + 可选 model)`，换模型自动全部失效重算。

### 接口与接缝

- `src/search-index.ts` 定义 `SearchIndex`：`search(query, filter, limit) → SearchHit[]`、`sync() → SyncReport`、`status()`。`SearchHit` 只带条目 id 与分数。
- `src/recall.ts` 与 `src/tools/list-memories.ts` 改走这个接口，命中后仍由 store 读回真条目再注入/返回；排序沿用现有语义：词法命中优先，可选余弦（阈值 0.35，`+ similarity × 0.1` tie-break）。
- 索引不可用（`node:sqlite` 不存在、FTS5 不可用、建库失败）一律退回现有启发式词法，不能硬失败；`doctor` 给出原因。
- 依赖：`node:sqlite` 是 Node 22 内置、零依赖，本机 Node 26.14 已实测 `fts5` 可用；CI 的 Node 22 job 上必须实测一次，不可用就走上面的回退。

验收：删掉索引文件后首次查询自动重建且结果一致；把索引文件写坏后自动重建；数据目录里不出现任何新文件；同步冲突副本不进索引；第二次查询只有 query 一条文本过 `embed`；`npm run verify` 在 Linux 与 Windows 两 job 全绿。

## 明确不做

MCP 入口与导出、图谱、团队 ACL、云同步、托管面板、外部 provider 才能用的语义搜索。

## 交接给开发主管：派单顺序

按块交，每块可独立验收与合并：

- 块 A（并行）：T0-1 → ADR-0105；T0-2 → ADR-0106；T0-3 → ADR-0107；T0-4 修 Windows 测试与 CI。
- 块 B（依赖 A 合并）：T1-1 → ADR-0108；T1-2 → ADR-0109；然后准备首版 release notes（发版等老板点头）。
- 块 C（依赖 B 合并）：阶段 2 索引 → ADR-0110，先做 `src/local-index.ts` 与 `sync-conflict.ts` 的边界测试，再接 `recall.ts`。

两块同时开工时改到的共用文件要错开：T0-1 与 T1-2 都碰 `src/config-catalog.ts` 必须在同一条线上串行；T0-2 与阶段 2 都碰条目目录扫描，阶段 2 复用 T0-2 的扫描函数，不要各写一份。
