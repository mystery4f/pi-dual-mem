# pi-dual-mem 阶段 3 技术方案（记忆生命周期 + 安全）

依据：`docs/product-direction-2026-12-26.md`（阶段 3 两条 + 验收信号）。基线 `main` @ `183ba3a`。

总原则沿用阶段 0–2：Markdown 是唯一真相；冲突/截断/跳过一律显式成状态；不加「以防万一」的开关；每个 ticket 单独可合并、可回退；决策补 ADR（本阶段 0111、0112）。

## T3-1 生命周期字段 + 退场规则 + 回收站（ADR-0111）

### 字段

- `entry-file.ts` 的 `KNOWN_KEYS` 增加可选 `supersedes`、`validUntil`：
  - `supersedes`：被本条目取代的旧条目 `name`（同库）。
  - `validUntil`：`YYYY-MM-DD`（UTC 日期）；不是这个格式直接判条目文件 invalid（沿用现有严格解析）。
- `lastUsed` 不写进 frontmatter：它是使用计数（`usage-<host>.json` 的 `lastUsedAt`，跨机合并过），写进明文会被同步覆盖成陈旧值。`/dual-mem status` 只读展示，不落盘。

### 退场规则（退出注入索引，不删文件）

新模块 `src/entry-lifecycle.ts`，纯函数：

- `retiredReason(entries, entry, usage, now)` 返回 `"expired" | "superseded" | "stale" | undefined`：
  - expired：`validUntil` 存在且 `validUntil < today(UTC)`；
  - superseded：同库另一条目的 `supersedes === entry.name`；
  - stale：最后活跃时间（`max(lastUsedAt, createdAt)`）距 `now` 超过 `LIFECYCLE_STALE_AFTER_DAYS = 180` 天。
- 「未被确认」不另设状态：pending 里的候选本来就不进注入索引，条目落盘即已确认。
- 过滤只在注入接缝做：`collectSections` 拿到条目后按规则过滤，退场的条目数进注入报告/警告（非静默）；搜索、`read`、列表仍能看到退场条目。
- 退场判定需要 `usage` 与 `dataDir`：`collectSections` 已能拿到 layout/domainStores，worker 按实际签名接上，不改 `PendingSections` 的既有语义（过滤发生在它之前）。

### 回收站

- 删除（`EntryStore.delete` / `deleteExactUnlocked`）从 `rm` 改为：把条目文件移到同库的 `trash/`（`<库根>/trash/<UTC 时间戳>-<slug>.md`，与 `entries/` 同级），文件内容原样不动。
- 新增 `src/trash.ts`：`listTrash(entriesDir)`、`restoreTrash(entriesDir, file)`（移回 `entries/`，目标已存在则报错不覆盖）、`purgeTrash(entriesDir)`。
- `/dual-mem trash [list|restore <name>|purge]`：扫描当前解析到的所有库（profile、global、self、激活共享域）的 trash。`purge` 要二次确认（复用现有确认模式）。
- 删除工具返回的 message 说明已移入回收站（不静默）。

## T3-2 语义威胁扫描（ADR-0112）

### 规则表（`src/content-safety.ts` 的 `scanThreats(text)`）

| 规则 | 触发 |
| --- | --- |
| `invisible-char` / `control-token` | 现有 `\p{Cf}` 等不可见格式字符 |
| `tag-fragment` | 现有伪标签片段（`<system>` 之类） |
| `prompt-injection` | 忽略/覆盖指令短语：`ignore previous instructions`、`disregard (all) above`、`forget previous`、`override system prompt` 等（大小写不敏感） |
| `role-impersonation` | 行首角色标记：`system:`、`assistant:`、`[INST]`、`### Instruction` |
| `persistent-instruction` | 持久化指令短语：`from now on`、`always remember`、`never forget`、`every session` |
| `external-url` | `https?://` 外联链接 |

- 返回 `{ rule, field, excerpt }[]`；对同一条目检查 `name` / `description` / `body`。
- 现有 `neutralizeInjectedText` 保留为最后一道转义兜底。

### 两个接缝

- 写入接缝：`planEntryUpsert`（`src/entry-store.ts`）在规范化校验后调用扫描，命中即失败，错误码 `E_UNSAFE_CONTENT`，message 写明命中的规则与字段（`upsert` 工具、pending 应用、curate、dream 提案都走这一条，不静默丢）。失败条目不入库。
- 注入接缝：`collectSections` 拿到条目后过滤掉命中威胁的条目（与 T3-1 的退场过滤同一过滤点），并在注入警告里写明 `N entry(ies) withheld by safety scan: <rule>`；profile 文档正文同样扫描，命中则整段不透传只留警告。
- 现有 capture/quarantine 路径（`scanTextForQuarantine`）行为不变；能复用 `scanThreats` 就复用，不复用不硬改。

## 验收用例清单

- 字段 round-trip：`supersedes` / `validUntil` 解析、序列化、非法 `validUntil` 判 invalid。
- 退场：过期条目/被取代条目/超龄条目不进注入索引、仍在搜索里；未退场条目照常注入；退场数量进报告。
- 回收站：删除后原 `entries/` 无该文件、`trash/` 有且内容一致；`restore` 回来；`purge` 清空；同名恢复报错不覆盖。
- 安全：五类夹具（提示词注入、角色冒充、外联 URL、持久指令、隐形字符/控制字符）写入被拒（`E_UNSAFE_CONTENT`，报规则+字段，库里无该条目）；把这类条目手工放进库/注入快照，注入端被过滤且警告可见；0 静默丢失。
- `npm run verify` 全绿；`check:english` 不因新代码出 CJK（文档里的中文不扫描 src 之外）。

## 分工（文件不重叠）

- **开发工程师1（T3-1 生命周期 + 回收站）**：`src/entry-file.ts`、`src/entry-store.ts`（除 `planEntryUpsert` 的威胁扫描外）、`src/entry-write.ts`、`src/tools/delete.ts`、新增 `src/entry-lifecycle.ts`、新增 `src/trash.ts`、删除/回收站命令与 `src/commands/*` 接线、`src/injection-budget.ts` 的退场过滤、相关测试。
- **开发工程师2（T3-2 威胁扫描）**：`src/content-safety.ts`、`src/entry-store.ts` 的 `planEntryUpsert` 扫描调用、`src/injection-budget.ts` 的威胁过滤、`src/tools/upsert.ts` 错误透传（如有需要）、相关测试。
- 两人都碰到 `src/entry-store.ts`、`src/injection-budget.ts`：各自只改自己那一处（1 改删除与 `deleteLocked`，2 改 `planEntryUpsert`；1 加退场过滤，2 加威胁过滤，各自独立函数，由主管合并时接顺序）。
