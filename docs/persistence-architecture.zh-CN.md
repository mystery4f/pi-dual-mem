# 持久化架构

[English](persistence-architecture.md) | 简体中文

本文是 `pi-dual-mem` 读取或写入的所有状态文件和目录的用户向地图。它描述当前源码，不是未来提案；本文只读，不改变任何存储格式、迁移或行为。

已按 2026-12-18 的当前源码核对。除非特别说明为配置文件，数据目录下的路径都相对于该目录。

## 摘要

- 权威记忆是每条一个 Markdown 文件，位于 `<dataDir>/profile/entries/`、`<dataDir>/global/entries/`、`<dataDir>/domains/self/<encoded-project-key>/entries/` 或 `<dataDir>/domains/shared/<domain>/entries/`。没有保存的索引文件；索引在加载时派生。
- `provenance-<host>.json`、`usage-<host>.json`、`changes-<host>.jsonl` 和 `quarantine/` 是条目周围的旁路状态和审计状态。它们不替代条目，可以与条目内容分开处理。
- 快照和会话域选择以自定义条目的形式存放在 Pi 的会话 JSONL 中，不是 `<dataDir>` 下的文件。
- ADR-0028 的 capture/dream 管线已在当前源码中实现，在 `<dataDir>` 下增加 `captures/`、`provisional/` 和 `dreams/`。issue #39 最初把这些路径称为“计划中”；这里把它们当作已实现的实时存储来记录。
- 用户配置备份在用户配置旁边的 `pi-dual-mem.json.bak`；条目文件不做自动备份。
- 可选的调试轨迹可写到 `<dataDir>/debug.log`（或 `debug.path`）；默认关闭，永不作为记忆来源，可安全删除。

## 路径与平台布局

默认数据目录是 `<agentDir>/dual-mem`（通常是 `~/.pi/agent/dual-mem`），其中 `<agentDir>` 是 Pi 的 agent 目录。用户配置中的 `dataDir` 会替换它；`~` 和 `~/` 会展开，相对值相对于进程工作目录解析。

项目桶名由 `src/project-key.ts` 中的 `encodeProjectKey()` 派生：路径分隔符变成 `__`，Windows 禁用字符变成 `_`，末尾的点和空格被删除，Windows 设备名会加前导 `_`，超过 200 个 UTF-8 字节的名字会截断并追加 `-<sha2568>`。因此项目目录可能长成 `github.com__owner__repo` 或 `local__home__user__work`。

Windows 与 POSIX 的差异：

- 实际文件系统使用宿主分隔符（Windows 是 `\`，POSIX 是 `/`）。`provenance-<host>.json` 和 `usage-<host>.json` 内部的 JSON 键路径在所有平台上都归一化为 `/`。
- 条目文件解析时会归一化 BOM 和 CRLF/CR 行尾为 LF，写入时使用 LF 和一个结尾换行。
- dream 报告文件名中的 `:` 和 `.` 会替换为 `-`，避免 Windows 非法字符。
- 编码后的项目键和条目 slug 规则的存在，是为了让名字在 Windows 和 POSIX 上都合法。

## 一览

| 存储 | 位置 | 格式 | 权威性与所有者 |
| --- | --- | --- | --- |
| 用户配置 | `<agentDir>/pi-dual-mem.json` | JSON | 插件设置；由 `src/config-writer.ts` 中的 `addDomainDefinition()`、`updateDomainDefinition()`、`fillConfigDefaults()` 和 `saveConfigDraft()` 写入 |
| 项目配置 | `<project>/.pi/pi-dual-mem.json` | JSON | 只允许 `domains`、`writePolicy`，以及被容忍的 `$schema`；插件通过 `activateProjectDomain()` 写入 `domains.active` |
| Schema | 仓库根 `pi-dual-mem.schema.json` | JSON Schema draft-07 | 静态包文件；通过 `$schema` URL 引用，运行时从不写入 |
| 条目 | `<dataDir>/{profile,global,domains/self/<key>,domains/shared/<domain>}/entries/<slug>.md` | Markdown + 行式 frontmatter | 权威记忆内容 |
| 来源 | `<dataDir>/provenance-<host>.json` | JSON v1 | 条目的信任标签；旁路状态，失败关闭 |
| 使用计数 | `<dataDir>/usage-<host>.json` | JSON v1 | 观察性计数；尽力而为 |
| 变更日志 | `<dataDir>/changes-<host>.jsonl` | JSON Lines | 只追加的写入/撤销日志 |
| 调试日志 | `<dataDir>/debug.log`（或 `debug.path`） | 只追加的文本行 | 仅用于诊断；默认关闭、尽力而为、永不作为记忆来源 |
| 隔离区 | `<dataDir>/quarantine/<id>.json` | JSON | 被拒绝的不安全候选；只保存脱敏预览和哈希 |
| 快照 | Pi 会话 JSONL 自定义条目 `pi-dual-mem:snapshot` | 会话条目中的 JSON | 按分支冻结的注入缓存；从条目派生 |
| 会话域 | Pi 会话 JSONL 自定义条目 `pi-dual-mem:session-domains` | 会话条目中的 JSON | 按会话覆盖激活的共享域 |
| 域识别器 | `<agentDir>/dual-mem/domain-detectors/{tsconfig.json,*.domain.ts}` | JSON 配置和 TypeScript 模块 | 用户识别器；插件只在缺失时自动创建 `tsconfig.json` |
| Capture（T0） | `<dataDir>/captures/<encoded-key>/{records,archive}/<id>.json` 和 `dream.lock` | 每条记录 JSON v1 | 供 dream 使用的原始 capture 缓冲 |
| 临时候选（T1） | `<dataDir>/provisional/<encoded-key>/{active,archive}/<dream-id>.json` | JSON | 持久化的 dream 提案和被拒绝的判定 |
| 复核条目 v2 | `<dataDir>/reviews/<encoded-key>/{pending,history}/<id>.json` 和 `migrated-v2.json` | ReviewItem JSON v2 与 `reviews.lock` | canonical 复核记录，含不可覆盖的决定审计和拒绝原因；从 provisional 候选/bundle 一次性迁移 |
| Dream 输出 | `<dataDir>/dreams/<timestamp>.md` 和 `projects/<encoded-key>/checkpoint.json` | Markdown 报告和 JSON checkpoint | 运行报告和幂等状态 |
| Durable dream 运行时（默认） | `<dataDir>/dream-durable/<encoded-key>/` | pi-durable JSONL 存储（session doc） | 默认开启且要求 `dream.model`；每个项目一个 conversation 及其持久 checkpoint |
| 待审队列 | 进程内存（`src/pending.ts`） | 内存 Map | 临时待确认写入；这个存储不持久化它 |

## 计划中 / 尚未实现

当前修订中没有只停留在计划中的 ADR-0028 存储路径：`captures/`、`provisional/`、`dreams/`、`dream.lock`、报告和 checkpoint 已由 `src/capture-store.ts`、`src/provisional-store.ts` 和 `src/dream.ts` 实现。issue #39 写在这些文件落地之前，因此把它们称为“计划中”；本文把它们当作实时存储，避免留下过时的“planned”标签。未来新增存储时，应在这里新增一节。

## 配置文件

### 用户配置：`<agentDir>/pi-dual-mem.json`

用途：插件级设置的唯一文件。它是 JSON（不是 YAML），顶层为标量键和嵌套组，由 `src/config.ts` 中的 `loadConfig()` 通过 `userConfigPath(agentDir)` 读取。

拥有的键遵循 `pi-dual-mem.schema.json`：顶层 `dataDir` 和 `writePolicy`，以及分组对象 `limits`（`index`、`injection`、`entryBody`、`description`）、`project`（`key`、`aliases`）、`domains`（`definitions`、`detectors`、`defaults`、`active`）、`curate`（`heuristics`、`maxPending`）、`pending`（`expireDays`）、`capture`（`assistant`、`thinking`、`window`、`toolCalls`）、`dream`（`model`、`nightly`、`sessionEnd`、`durable`、`candidateSummaryWindow`）、`semantic`（`provider`）、`recall`（`auto`：`enabled`、`maxConfirmed`、`maxPending`、`maxChars`）以及 `debug`（`enabled`、`path`）。下文用点号路径指代组内字段；旧的顶层上限键（`indexCharLimit`、`injectionCharLimit`、`entryBodyCharLimit`、`descriptionCharLimit`）、`projectKey`、`projectAliases`、`domainDefinitions`、`domainDetectors`、`defaultDomains`、旧的 `domains` 数组，以及旧的顶层点号键（`curate.*`、`dream.*`、`semantic.provider`）不读取也不兼容。Schema 使用 `additionalProperties: false`。非法值会产生警告并回退到默认值，插件仍会加载。文件缺失是正常情况；JSON 损坏会产生警告并按缺失处理。自动召回默认关闭；开启后 `recall.auto.maxConfirmed` 默认 0，只浮出待审提案，除非设为大于 0 以选择附带已确认条目，因为常驻索引已经包含已确认条目。

写入者：`src/config-writer.ts` 中的 `addDomainDefinition()`、`fillConfigDefaults()`、`loadConfigDraft()` 和 `saveConfigDraft()`。`addDomainDefinition()` 由 `/dual-mem domain new` 和 `dual_mem_create_domain` 工具触发，校验新域的名字/说明和现有 `domains.definitions` 形状；`fillConfigDefaults()` 由 `/dual-mem config-fill` 触发，补上所有缺失的默认键。`/dual-mem config` 打开 editor slot 的配置面板（`src/ui/config-panel.ts`）：通过 `loadConfigDraft()` 加载草稿（默认值只在内存中叠加，保留已有值、未知键和自定义 `$schema`），行内校验取值，只在显式保存时通过 `saveConfigDraft()` 写入（解析器警告会拒绝整次写入；草稿未变化不重写；文件变化前先备份）。所有写入者都读取现有对象，并在文件发生变化时：

- 把现有文件复制到 `<configPath>.bak`（覆盖上一个备份）；
- 写入 `<configPath>.tmp`；
- 原子地把临时文件重命名为配置路径。

拒绝写入时文件保持逐字节不变。这个配置写入没有锁；写入失败时可能留下 `.tmp` 文件。成功校验后重写时，插件保留未知的现有键，并在设置域定义时先写入 `$schema`。

示例：

```json
{
  "$schema": "https://raw.githubusercontent.com/mystery4f/pi-dual-mem/main/pi-dual-mem.schema.json",
  "dataDir": "~/.pi/agent/dual-mem",
  "limits": {
    "index": 12000,
    "injection": 30000,
    "entryBody": 4000,
    "description": 200
  },
  "domains": {
    "definitions": {
      "pi-plugin": "Knowledge about Pi plugins"
    },
    "detectors": {},
    "defaults": [],
    "active": []
  },
  "project": {
    "aliases": {}
  },
  "capture": {
    "assistant": false,
    "thinking": false,
    "window": 120,
    "toolCalls": { "enabled": false, "paths": false, "failures": false }
  },
  "curate": { "heuristics": true, "maxPending": 5 },
  "pending": { "expireDays": 7 },
  "dream": {
    "model": null,
    "nightly": { "enabled": false, "at": "03:00" },
    "sessionEnd": { "enabled": false },
    "durable": { "enabled": true },
    "candidateSummaryWindow": 120
  },
  "semantic": { "provider": null },
  "debug": { "enabled": false }
}
```

### 项目配置：`<project>/.pi/pi-dual-mem.json`

用途：按项目覆盖，由 `src/config.ts` 中的 `projectConfigPath(cwd)` 读取。只接受 `PROJECT_CONFIG_KEYS` 中的顶层键：`domains` 和 `writePolicy`；`$schema` 被容忍，但不参与校验。`domains` 对象中项目只能设置 `active`；其他子键会警告并被忽略，项目 `domains.active` 整份替换用户级 `domains.defaults`，同时保留用户的 `definitions` 和 `detectors`。其他顶层键会产生警告，并从有效项目值中删除。数组会整份替换用户级数组。插件对这个文件只读；没有代码写入它，因此在项目中激活域需要手动编辑（或使用 `/dual-mem domains` 的会话覆盖，存入会话 JSONL）。

文件缺失是正常情况。JSON 非法或值不是对象会产生警告并按缺失处理；单个值非法会警告并使用默认值。旧的 `settings.json` 键 `"pi-dual-mem"` 不再读取；会有一条警告指向新配置文件。

### Schema：`pi-dual-mem.schema.json`

用途：用户配置和项目配置的编辑器校验。它位于包/仓库根，随打包文件发布，不复制到数据目录。两个配置读取器都接受 `$schema` 键；写入器默认使用 `src/config.ts` 中的 `SCHEMA_URL`。

## 核心记忆：条目和派生索引

### 条目库

`DomainLayout` 和 `DomainStores`（`src/domain-store.ts`、`src/domain-stores.ts`）把位置映射到目录：

- profile：`<dataDir>/profile/entries/`
- global：`<dataDir>/global/entries/`
- self（当前项目）：`<dataDir>/domains/self/<encodedProjectKey>/entries/`
- 共享域：`<dataDir>/domains/shared/<domain-name>/entries/`

`MemoryLocation` 是 `"profile"`、`"global"`、`"self"` 或共享域名。profile 库在 global 之前解析；共享库按激活顺序解析；未定义的激活域会跳过并警告。

旧布局：较旧的 `<dataDir>/projects/<encodedKey>/MEMORY.md`（以及可选的 `.dates.json`）会在首次解析时迁移，前提是自身域目录不存在。旧目录重命名为 `domains/self/<encodedKey>/`，`MEMORY.md` 的每一行变成一个条目文件，原始文件保留为条目目录旁边的 `MEMORY.md.bak`。旧的 `notes/`、`MEMORY.md.dates.json` 和带日期的 `MEMORY.md.bak.*` 不转换也不移动，留在 `domains/self/<encodedKey>/` 内。如果新旧目录都存在，旧目录保持不动并警告。迁移是幂等的，只在旧文件/目录存在时运行；见 `src/domain-store.ts` 中的 `migrateLegacyProject()` 和 `convertLegacyMemoryFile()`。

### 条目文件格式

`src/entry-file.ts` 定义了一种刻意最小的 Markdown 格式：行式 frontmatter，不是通用 YAML。已知键只有 `name`、`description`、`type`、`created`、`modified`。`name` 必需；`description` 可选（缺失时索引从正文派生）；`type` 是 `preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow` 之一。未知键或未闭合的块会让文件无效。

```markdown
---
name: Check git state before editing
description: Verify branch and dirty files before touching a worktree
type: convention
created: 2026-12-17T10:00:00.000Z
modified: 2026-12-17T10:00:00.000Z
---

Run `git --no-pager status -sb` before editing files.
```

来自 `src/entry-file.ts` 和配置的上限：名字最多 120 字符，正文默认 4,000 字符，描述默认 200 字符，派生索引默认每个库 12,000 字符（`indexCharLimit`）。正文除行尾归一化和去掉首尾空行外按原样保存；注入只发送派生索引行，从不发送正文。

文件名是 `slugForName()` 生成的 slug：禁用文件名字符变成 `_`，末尾的点和空格删除，空名字变成 `entry`，超过 80 个 UTF-8 字节的名字会按完整字符截断并追加 `-<sha256[0..8]>`。如果新条目的 `<slug>.md` 已存在，`freeSlugPath()` 会尝试 `<slug>-2.md`、`<slug>-3.md`，依此类推。条目的逻辑键是 frontmatter 中的 `name`，不是文件名。

### 读取、写入和损坏行为

`src/entry-store.ts` 中的 `EntryStore` 读取库目录中的每个 `*.md`，但排除 `*.md.bak`；目录缺失按空库读取。无效文件被跳过，收集为带原因的 `InvalidEntryFile`，由 status/audit 报告，而不是自动修复。派生索引的排序是分类顺序、创建时间、名字。

每次 upsert 和 delete 都通过 `src/store.ts` 中的 `withLock()` 获取库锁 `<entriesDir>.lock`（独占 `open("wx")`，最多等待 2 秒，锁文件 10 秒后视为陈旧，持有期间靠心跳续租，在 `finally` 中只在锁内的持有者令牌属于自己时才删除）。每次覆盖写都通过 `src/file-lock.ts` 中的 `atomicWrite()` 完成：在目标目录内写临时文件，再用 `renameWithRetry` 改名覆盖目标。改名失败时旧文件保持完整有效，可能残留一个 `.tmp-` 文件。不会保留自动备份副本。删除会移除条目文件。`src/entry-move.ts` 中的跨库搬移先写目标、再删源，如果删源失败会尝试回滚目标；两个库使用不同的锁，因此两步之间崩溃不是跨两个存储的原子操作。

谁写条目：`dual_mem_upsert`、`dual_mem_delete`、`dual_mem_move`、`/dual-mem undo`、在 `/dual-mem pending` 中确认后的待写入、确认后的启发式整理，以及确认后的 dream 候选。谁读条目：注入快照构建、`dual_mem_read`、`dual_mem_list_memories`、status/audit、旧布局迁移和 dream 扫描。待审提案明细：`dual_mem_list_pending` 通过 `src/recall-pending.ts` 只读读取 canonical `reviews/<encoded-key>/pending/` 队列及 legacy 待审 bundle/候选；从不应用或确认它们。

除了读取条目文件，没有保存的索引或容量计数器。删除条目文件就是删除记忆。无效条目文件永远不会被插件静默删除。

## 旁路状态和审计存储

跨机同步的旁路文件带主机后缀：来源、使用计数和变更日志写成 `<name>-<host>.<ext>`（例如 `changes-<host>.jsonl`），其中 `<host>` 是 `os.hostname()` 转小写后把 `[a-z0-9-]` 之外的连续字符合并替换为 `-`。写入永远写本机文件；读取时（`src/host-file.ts` 的 `listHostScopedFiles()`）合并所有主机文件以及旧的无后缀文件，并跳过 `.sync-conflict-*` 副本。使用计数的修改只对本机文件做读-改-写，避免把其他机器的计数重复累加进来；合并读时每个键的 `injections`、`reads`、`lists` 相加、`lastUsedAt` 取最晚。来源合并读每个键保留 `createdAt` 最新的记录；只要至少存在一个能正常解析的来源文件就返回 `ok: true`（`entries` 为空对象也算有效），没有文件或任一文件不可读/无效则失败关闭。变更日志合并读按 `id` 去重并按 `timestamp` 排序。dream 项目活动文件同样带后缀（`dreams/activity/<encoded-project-key>-<host>.json`），合并读取最新的 `updatedAt`/`observedAtMs`。

### 来源：`<dataDir>/provenance-<host>.json`

用途：记住每个条目的信任等级和来源，而不修改条目 Markdown。`src/provenance.ts` 用 `<path>.lock` 和临时文件+重命名保护它；来源操作是尽力而为，从记忆写入路径中永不抛错。

格式：带 `version: 1` 和 `entries` 的 JSON 对象，键是库相对条目目录加条目名，所有平台都用 `/`。示例键形如 `global/entries/<entry-name>` 或 `domains/shared/pi-plugin/entries/<entry-name>`。

```json
{
  "version": 1,
  "entries": {
    "global/entries/Check git state before editing": {
      "level": "manual",
      "source": "upsert",
      "createdAt": "2026-12-17T10:00:00.000Z"
    }
  }
}
```

等级是 `manual`、`model`、`capture`；来源是 `upsert`、`confirm`、`curate-heuristic`、`curate-model`、`legacy`。直接工具写入记录 `manual`/`upsert`；确认的待确认工具写入记录 `manual`/`confirm`；确认的启发式整理记录 `manual`/`curate-heuristic`；确认的 dream 候选记录 `manual`/`curate-model`（写入本身仍标记为 manual，因为由人确认）；reset 会把所有现有目标重建为 `manual`/`legacy`。搬移保留源记录的等级/来源/创建时间；删除会移除记录。`model` 和 `capture` 标签永远不会通过当前注入门，注入门只接受 `manual`。

缺失、不可读或无效的旁路文件失败关闭：当没有任何来源文件或任一文件不可读或无效时，`read()` 返回 `ok: false`；存在文件但 `entries` 为空对象时仍返回 `ok: true` 且记录为空，每个条目解析为 `capture`，因此在旁路文件修复前没有任何条目能通过 `manual` 注入门。只要任一记录或顶层形状无效，校验就拒绝整个旁路文件，不会挽救单条记录。`src/provenance.ts` 中存在 reset 辅助函数 `ProvenanceStore.reset()`，但当前源码中没有 `/dual-mem` 命令或工具调用它；今天的恢复方式是手动修复/替换或代码级调用，UI 会警告旁路文件不可用。`reset()` 只重写本机文件并写入新的 `createdAt`，因此其记录在合并读中胜出，其他主机的文件会一直保留到被改写。删除旁路文件不是无操作：它会移除信任标签并抑制注入，直到重新创建。

### 使用计数：`<dataDir>/usage-<host>.json`

用途：记录注入、读取和列表的观察性计数。`src/usage.ts` 使用 `<path>.lock` 和临时文件+重命名；所有修改都吞掉锁/写错误，因为使用计数绝不能导致记忆操作失败。

格式：version 1，键是库相对条目目录，与来源相同的归一化（`global/entries/<name>`、`domains/self/<encoded>/entries/<name>`、`domains/shared/<domain>/entries/<name>`）。每条记录有整数 `injections`、`reads`、`lists`，以及可选的 ISO `lastUsedAt`。

```json
{
  "version": 1,
  "entries": {
    "global/entries/Check git state before editing": {
      "injections": 3,
      "reads": 1,
      "lists": 0,
      "lastUsedAt": "2026-12-17T10:05:00.000Z"
    }
  }
}
```

写入者在捕获新冻结快照时调用 `recordInjections()`（复用现有快照时不调用，status 的查看会传 `recordUsage: false`），唯一成功的按名读取调用 `recordRead()`，列表页实际返回的每个条目调用 `recordLists()`，成功删除调用 `deleteEntry()`，成功搬移调用 `moveEntry()`。`/dual-mem status reset` 调用 `reset()`，在同一把锁下删除所有主机的 `usage-*.json` 和旧的 `usage.json`。修改只对本机文件读-改-写；`read()` 合并所有主机文件并相加计数。文件缺失或损坏会在下一次读/写时按空处理；插件绝不会因为它而让记忆操作失败。计数没有自动保留或迁移，撤销也不会回滚计数。`status`、audit、确定性 dream 发现和报告会读取它；删除文件只会重置计数。

### 变更日志：`<dataDir>/changes-<host>.jsonl`

用途：供 `/dual-mem log` 和 `/dual-mem undo` 使用的只追加历史。`src/changes.ts` 中的 `ChangeLog` 用 `appendFile` 把 JSON 对象加换行追加到本机文件（`changes-<host>.jsonl`）；没有锁、轮转或保留上限。`read()` 合并所有 `changes-*.jsonl` 和旧的 `changes.jsonl`，按 `id` 去重、按 `timestamp` 排序，并跳过空行、格式错误的 JSON 和形状校验失败的记录；文件缺失按空列表读取。

示例记录（字段随操作变化；旧记录会省略可选字段）：

```json
{"id":"8b6c...","timestamp":"2026-12-17T10:00:00.000Z","scope":"global","operation":"upsert","oldContent":null,"newContent":"Run git status before editing.","oldCategory":null,"newCategory":"convention","name":"Check git state before editing","oldDescription":null,"newDescription":"Verify branch and dirty files","storePath":"/home/user/.pi/agent/dual-mem/global/entries"}
```

操作是 `upsert`、`delete`、`move` 和 `undo`；记录包含旧/新内容、分类和描述、scope/domain、搬移的可选目标 scope/domain、撤销记录的 `undoneId`，以及源/目标存储路径。成功且内容有变化的写入追加记录；撤销追加一条 `undo` 记录，而不是编辑历史。删除文件会丢失撤销和日志历史，但不改变条目。部分写入的一行只会影响该行之后的读取。

### 隔离区：`<dataDir>/quarantine/<id>.json`

用途：保留不安全整理文本或模型提案的证据，而不持久化不安全的原文。`src/quarantine.ts` 中的 `QuarantineStore` 每条记录写一个 JSON 文件，`<id>` 形如 `q-<uuid>`，使用临时文件+重命名；因为 id 唯一，没有锁。`list()` 忽略不可读或无效文件，目录缺失按空处理；`get()` 校验 id 和文件内容；`delete()` 删除一条记录文件。记录没有自动过期。

```json
{
  "id": "q-2f7c...",
  "source": "model",
  "rule": "prompt-override",
  "preview": "[REDACTED] preview text ...",
  "originalHash": "sha256-of-original",
  "createdAt": "2026-12-17T10:00:00.000Z"
}
```

规则是 `injection-tag`、`role-marker`、`prompt-override`、`secret-private-key`、`secret-assignment` 和 `secret-token`。`preview` 已脱敏并中和，上限约 240 字符；`originalHash` 是原文的 SHA-256；原始文本从不存储。`source: "capture"` 由启发式整理使用（`src/curate.ts`）；`source: "model"` 由 dream 候选处理使用（`src/dream.ts`）。原始 capture 清洗会在写 T0 前拒绝类似注入的用户提示，并且不会创建隔离记录。该目录由 `/dual-mem quarantine list|show|delete` 引用；删除记录不改变条目。

### 调试日志：`<dataDir>/debug.log`

用途：插件活动的可选诊断轨迹，由 `src/debug.ts` 中的统一日志器写入。默认关闭，永远不是记忆来源；条目从不依赖它。路径来自用户配置 `debug.path`（支持 `~` 展开），未设置时默认为 `<dataDir>/debug.log`。

规则：
- 配置只允许写在用户级。项目配置若试图设置 `debug`（或除 `domains`、`writePolicy` 之外的任何顶层键），会被忽略并给出警告，因此项目文件永远无法打开日志。
- 每条记录占一行：一个 ISO 时间戳、一个模块前缀（如 `[pi-dual-mem:config]`、`[pi-dual-mem:session]`、`[pi-dual-mem:inject]`、`[pi-dual-mem:capture]`、`[pi-dual-mem:dream]` 或 `[pi-dual-mem:tools]`）、事件名，以及可选的 JSON 快照。
- 关键节点（`session_start`、`before_agent_start`、`session_compact`、`session_tree`、`agent_settled`、状态构造、工具错误、capture 追加、dream 进度）的快照覆盖配置摘要、激活与已定义域、每个库的条目数和索引用量、快照/注入预算、待处理与 dream 进度、capture 计数以及工具错误。
- 条目的正文、描述、渲染文本、密钥、token、API key 和认证头永不记录；日志器会脱敏匹配的键并截断过长的字符串和数组。
- 追加是尽力而为：按需创建父目录，写失败被吞掉，绝不影响钩子、工具或主流程；并发写入在进程内串行化，记录不会被交错或截断。
- 测试可调用 `debugLogger.flush()` 等待排队写入。任何时候删除 `debug.log` 只丢失轨迹，不影响其他任何东西。

## 会话级状态（位于 Pi 会话 JSONL 中）

这些不是 `<dataDir>` 下的文件。它们由 `pi.appendEntry()` 写入 Pi 核心管理的当前 Pi 会话 JSONL；生命周期跟随会话的分支/fork/压缩/恢复。

### 快照：自定义类型 `pi-dual-mem:snapshot`

`src/snapshot.ts` 中的 `SnapshotService` 捕获渲染后的 `global` 和 `domains` 块以及预算元数据一次，然后持久化一个自定义条目：

```json
{
  "sessionId": "session-id",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "global": "- [convention] ...",
  "domains": "...",
  "budget": { "limit": 30000, "used": 1200, "hidden": 0, "overLimitBy": 0, "unreadable": [] }
}
```

`ensure()` 复用分支上该会话最新的快照，包括 fork 回退行为，避免重新捕获；`refresh()` 重新捕获并追加另一个条目。`findLatestSnapshot()` 忽略格式错误或与旧版本不兼容的负载；使用 `project` 而不是 `domains` 的旧快照仍可作为旧版自身域文本读取。自定义条目缺失或损坏只会在需要时触发新捕获。快照从条目派生，会话丢弃时可以安全丢失；从活动会话中删除它会丢失冻结视图，直到刷新/压缩。会话由 Pi 管理，不由插件管理。

### 会话域：自定义类型 `pi-dual-mem:session-domains`

`src/session-domains.ts` 把 `/dual-mem domains` 的选择存为：

```json
{
  "sessionId": "session-id",
  "domains": ["pi-plugin", "git"],
  "createdAt": "2026-12-17T10:00:00.000Z"
}
```

分支上最新的有效匹配条目获胜；fork 回退使用分支上最新的条目。缺失或无效条目回退到配置的激活域列表。该条目只覆盖该会话的共享域激活，从不编辑 `.pi/pi-dual-mem.json`。

### 待审队列（内存中）

`src/pending.ts` 中的 `PendingWrites` 是 `writePolicy: "confirm"` 下创建的待确认写入的进程内 Map。工具写入以及被扣留等待确认的启发式/启发式确认写入会获得类似 `pending-1` 的 id；它们不由这个队列持久化，除非其他东西（例如 dream 候选）持久化了对应的临时记录，否则在 reload/重启时丢失。确认会执行存储的回调，并记录来源/变更日志/使用计数副作用；拒绝会调用可选的 reject hook。Dream 候选是持久化在 `provisional/` 下的临时记录，也是共享 active 池的唯一事实来源：`src/pending-reconcile.ts` 构造共享待确认句柄，各会话在会话启动、状态刷新、审阅面板打开/确认/拒绝时拉取对账。共享与本地条目按 id 合并后进入面板与状态计数（`shared`/`local`/`refused`）；已被其他会话处理或拒绝的候选会提示 stale 并移除，不会重复应用，读取失败时保留旧共享视图而不清理。确认会执行存储的回调（共享候选委托临时记录操作）并记录来源/变更日志/使用计数副作用；拒绝会标记共享候选为 refused。工具与启发式写入仍为进程内状态，重启后消失；不要混淆两者的生命周期。

## 域识别器和元数据

`src/domain-detectors.ts` 通过 TypeScript 感知的加载器（`createRequire` 加生成的加载器路径）读取 `<agentDir>/dual-mem/domain-detectors/` 下排序后的 `*.domain.ts`。插件不写任何 `*.domain.ts`；这些文件属于用户（例如本机观察到的 `code.domain.ts`）。

插件首次使用时会在缺失时自动创建 `domain-detectors/` 目录和 `tsconfig.json`，使用严格 TypeScript 设置并包含 `**/*.domain.ts`。现有 `tsconfig.json` 永远不会被覆盖。无效的识别器导出、加载错误、重名、`detect()` 抛错或非布尔结果会产生警告，并在该次读取中忽略。数据目录下没有额外的域元数据文件：域定义在用户配置的 `domainDefinitions`，零代码识别规则在 `domainDetectors`，共享域条目在 `domains/shared/<name>/entries/`。

## ADR-0028 capture / dream 管线（已实现）

管线按 `encodeProjectKey(projectKey)` 分项目，把原始观察、dream 提案、运行报告和 checkpoint 存为独立存储。它从不直接写正式记忆条目；必须由人确认提案。

### T0 capture：`<dataDir>/captures/<encoded-key>/`

布局和所有权：

- `records/<id>.json`：由 `src/index.ts` 中的 capture 钩子和 `src/capture-store.ts` 中的 `CaptureStore` 写入的活动 capture 记录。
- `archive/<id>.json`：由保留期清理或旧版归档回收移动到这里的历史记录。
- `dream.lock`：每个项目的 dream 租约锁文件，保存 `{ v: 2, token, pid, hostname, sessionId, startedAt }`；持有者每 30 秒刷新一次 mtime。

记录格式 `CaptureRecord`（`v: 1`、`id`、`projectKey`、`root`、`cwd`、`sessionId`、`createdAt`、`kind`，以及按 kind 的字段）：

- `kind: "user"`：`text` = 经过密钥脱敏和注入扫描后的用户提示。
- `kind: "tool"`：有界的工具调用记录，仅在 `capture.toolCalls` 允许时写入。`tool: { name, outcome: "ok"|"failed", path?, error? }`；`path` 只取自 `file_path`/`path`/`notebook_path`/`filePath`（`paths` 开启时写入），`error` 是失败调用的一行脱敏摘录，最多 400 字符。带 `target` 的旧记录仍可读取，且保持原样。
- `kind: "assistant"`：可选的 `text` 和/或 `thinking`，仅在 `capture.assistant` / `capture.thinking` 启用时记录（两者默认 `false`）。

```json
{
  "v": 1,
  "id": "20261217T100000123Z-6ce9053f",
  "projectKey": "github.com__mystery4f__pi-dual-mem",
  "root": "/home/user/work/pi-dual-mem",
  "cwd": "/home/user/work/pi-dual-mem",
  "sessionId": "session-id",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "kind": "user",
  "text": "Please check the persistence docs."
}
```

生命周期和失败行为：

- 写入按会话在进程内串行，先写 `<path>.tmp-<pid>-<time>`，再原子重命名为 `<id>.json`；一个活动项目最多 10,000 条记录。去重窗口按会话/kind 为 10 秒；用户/助手文本会脱敏并做注入扫描（正文不截断）；工具记录的 path（240 字符）、error（400 字符）与旧 target 字段在截断前脱敏并压成单行；命中注入规则的文本会被跳过而不是存储；capture 失败在钩子调用方每个会话最多警告一次。
- 读取忽略缺失目录；损坏或无效的 JSON 文件计入 `unreadable` 并留在磁盘上。`scanSnapshot()` 读取最近的 `capture.window` 条活动记录（默认 120），提供模式读取位置时只取该位置之后的活动记录，`outsideWindow` 为窗口之外尚未读取的记录数；`readHistory()` 读取活动区加归档区，按 id 去重并按时间排序，供 dream 上下文使用。dream 提示词汇总最近的 `dream.candidateSummaryWindow` 条临时候选（默认 120）。
- `archive()` 原子地把选中的活动文件重命名到 `archive/`；源缺失但目标已存在视为已移动（幂等重试）。移动失败的文件留在活动区。`archiveExpired()` 把早于固定 30 天 `CAPTURE_RETENTION_MS` 窗口的活动记录移入 `archive/`，在每次 dream 扫描前运行；读取 capture 不会归档记录，每个 dream 模式各自在 checkpoint 中记录读取位置。归档文件没有自动保留或清理；删除活动记录会丢失活动观察，删除归档记录会改变以后提供给 dream 的历史。

### T1 临时候选：`<dataDir>/provisional/<encoded-key>/`

布局和格式：

- `active/<id>.json`：待处理和已拒绝的候选。
- `archive/<id>.json`：成功确认后移动到这里。

`src/provisional-store.ts` 中的 `ProvisionalStore` 把 id 派生为 `dream-<sha256(projectKey + "\\n" + signature) 的前 8 个十六进制字符>`，其中 signature 是 `action|scope|domain|normalized-name`。候选包含 `id`、`projectKey`、`action: "upsert"|"delete"`、`scope: "global"|"domain"`、可选 `domain`、`category`、`name`、`description`、可选 `content`、`reason`、`status: "pending"|"refused"`、`source: "dream"`、`createdAt`、`updatedAt`，以及可选 `scan: { total, scanned, outsideWindow }`。

```json
{
  "id": "dream-274ffb53",
  "projectKey": "github.com__mystery4f__pi-dual-mem",
  "action": "upsert",
  "scope": "domain",
  "domain": "pi-plugin",
  "category": "gotcha",
  "name": "Do not edit files with bash",
  "description": "Use the anchored edit tool instead",
  "content": "...",
  "status": "pending",
  "source": "dream",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "updatedAt": "2026-12-17T10:00:00.000Z"
}
```

生命周期：save 通过临时文件+重命名写入 `<id>.json`；已有 id 保留之前的状态和创建时间，同时更新内容；拒绝把 `status: "refused"` 写入活动文件，保留文本和判定供以后的 dream 摘要和冲突检查使用；确认把文件移动到 `archive/`；`listActive()` 忽略损坏文件。候选变更按候选文件串行化，使用 `active/<id>.json.lock`（携带 token、pid 与时间戳；30 秒无更新视为陈旧；调用方最长等待 5 秒）：save、拒绝、归档与 `withPendingCandidate` 确认事务可跨会话安全进行，确认持有锁完成记忆写入与归档，并发确认/拒绝只有一个成功，失败方返回 stale。`runDream` 在开始时快照活跃候选签名，保存阶段跳过已消失的签名，因此扫描或模型等待期间被确认的候选不会被重新创建；保存返回 refused 判定时记 `refused-collision` 且不入队。活动和归档文件没有自动过期；拒绝记录有意留在 `active/` 中作为持久判定，归档文件不会被活动列表加载。

### 提案 bundle 与事务：`<dataDir>/provisional/<encoded-key>/bundles/` 和 `<dataDir>/transactions/<encoded-key>/`

`src/bundle-store.ts` 中的 `BundleStore` 把相关的 dream 操作按顺序保存为一个 bundle，与单条临时候选分开存放。`active/<bundle-id>.json` 保存待处理、已拒绝和已撤回的 bundle，`archive/<bundle-id>.json` 保存已确认的 bundle，`bundles.lock` 串行化 bundle 写入。bundle id 为 `bundle-<sha256(projectKey + "\n" + summary + "\n" + 操作标识) 的前 8 个十六进制字符>`。操作支持 `upsert`、`delete`、`create_domain` 和 `update_domain`；移动在同一个 bundle 中用 `delete` 加 `upsert` 表示。每个操作携带基线指纹：条目为 `absent` 或基于 name、type、description、body 的 SHA-256；共享域为定义描述与激活状态的 SHA-256。

`src/bundle-transaction.ts` 负责整体校验：`createBundleProposal()` 生成提案并记录基线，`confirmBundle()` / `rejectBundle()` 整体确认或拒绝。执行顺序是域操作、删除、写入。确认时持有 `bundles.lock` 以及所有受影响条目库的锁（`<entries-dir>.lock`，按路径排序），先按当前状态预检全部操作，基线不一致时在任何写入前返回 `E_STALE`。写入前把受影响的条目目录、bundle 目录、用户与项目配置文件及其 `.bak`、`changes-<host>.jsonl` 快照保存到 `<dataDir>/transactions/<encoded-key>/<bundle-id>-<transaction-id>.json`。任一操作失败会回滚快照并删除事务文件；崩溃留下的文件由 `recoverBundleTransactions()` 处理：`prepared` 回滚，`committed` 归档 bundle。损坏的事务文件会失败关闭并留在磁盘上供检查。应用的条目变更仍写入普通 `changes-<host>.jsonl` 记录；`/dual-mem undo` 仍按最新单条记录撤销。

### Canonical 复核存储与拒绝反馈：`<dataDir>/reviews/<encoded-key>/`

`src/review-store.ts` 中的 `ReviewStore` 拥有 canonical `ReviewItem` v2 记录（`schema: 2`）。`pending/<id>.json` 保存待确认条目；`history/<id>.json` 保存 applied/rejected/refused/withdrawn 条目以及不可覆盖的 `decision` 审计（`outcome`：`confirmed`/`rejected`/`refused`/`withdrawn`，`by`：`user`/`policy`/`dream`/`system`，可选 `code`/`note`/`reason`，`at`）。持久化的 `withdrawn` 只能从 pending 的 dream 来源条目经 `withdrawPending()` 或 `withdrawBundle()` 产生，且不进入 `recentRejections()` 与拒绝反馈指纹。超过 `pending.expireDays`（默认 7）的 pending 条目在读取时投影为 `withdrawn`，附带 `decision: { outcome: "withdrawn", by: "system", reason: "expired", at }`（ADR-0109）：该投影不写任何文件、不产生拒绝反馈，也绝不改动已决定的历史记录。写入使用临时文件+重命名与项目锁 `reviews.lock`。首次读取时，旧 provisional 单条候选和提案 bundle 会一次性迁移为 v2，保留 id、状态、签名和操作；`<dataDir>/reviews/<encoded-key>/migrated-v2.json` 标记迁移完成，并记录迁移后 canonical `pending` 与 `history` 条目的总数。同一确定性旧 id 可以合法地同时出现在 `active/` 与 `archive/`：迁移让 active 记录保留原 id，把 archived 副本写入确定性的 `<id>-archive`（必要时追加数字后缀）以保留两条决定，重试和同步按同一规则匹配而不重复写入。迁移在写入前校验全部旧输入以及与现有 canonical 文件冲突；写入失败回滚本次新建文件，缺少迁移标记但已有部分 canonical 文件时按 id、签名和状态识别已迁移项并继续补齐。损坏的旧 JSON 抛出带路径的 `ReviewMigrationError` 且不改动旧文件，与现有 canonical 冲突仍失败关闭。旧 provisional/bundle 目录继续保留用于事务兼容；`confirmBundle()` / `rejectBundle()` 通过 `recordDecision` 记录 canonical 决定。决定不可覆盖（陈旧更新返回 `E_STALE`）。canonical 存储不提供跨状态冲突查询；被拒绝和策略拒绝的签名通过 `recentRejections()` 反馈进入做梦去重，pending 候选仍留在 provisional 池中。拒绝原因码为 `duplicate`、`not-worth`、`wrong-scope`、`wrong-domain`、`wrong-category`、`bad-wording`、`unsafe`、`other`，说明可选。`recentRejections()` 最多返回最近 10 条（上限 50）用户拒绝或策略拒绝条目，仅含签名、动作/目标/领域、操作摘要、原因码/短说明和时间；字段折叠为单行、移除控制字符、命中隔离/安全扫描的字段替换为 `[redacted]` 并截断，不返回被拒全文。`buildDreamPrompt` 和 `dream_list_candidates` 注入这些反馈并附不要重复的提示，同时区分 `user-rejected` 与 `policy-refused`。

### Dream 运行：`<dataDir>/dreams/` 和 durable checkpoint

`src/dream-run.ts` 通过四个阶段协调手动 `/dual-mem dream-nightly`：`prepareRun`（锁、扫描、输入组装）、`executeRun`（模型/执行器、准入）、`finalizeRun`（checkpoint、归档、报告、journal、通知）和 `failRun`（失败报告、journal、释放锁），共享同一个 session 对象。触发决策是纯规划函数：`src/dream-dispatch.ts` 的 `planPendingTrigger(input)` 在显式的 `idle`/`dispatching`/`shutting-down` 状态机下返回动作（`none`/`run`）、原因（`manual`、`session-end`、`nightly`）、声明（`manual`、`rerun`）、资格标志以及可选的 `retryAfter`/`discardRerun`/`previousError`；`src/dream-session-end.ts` 的 `planSessionEndTick(input)` 返回去抖/冷却决策。定时运行的 `previousError` 受 `DREAM_PREVIOUS_ERROR_MAX_CHARS`（2,000 字符）限制。它通过 `acquireDreamLock()` 获取项目租约锁 `<dataDir>/captures/<encoded-key>/dream.lock`；竞争运行会收到 `"Dream is already running for this project."`。锁带唯一 token，并每 30 秒刷新一次 mtime；连续 10 分钟没有刷新的锁视为陈旧，通过原子 rename 移走后重新检查再接管。释放时只删除 token 仍匹配的锁，写入型阶段前也会校验锁仍属于本次运行。结束的运行只有在其 run id 仍与当前一致时才清除项目 active 标记。

`/dual-mem dream-nightly` 可选接受尾随文本作为一次性本轮请求，上限 500 字符（`DREAM_ROUND_REQUEST_MAX_CHARS`）。纯空白视为无请求；超过上限会警告且不启动运行。请求在 follower 会话排队时保存在 `DreamManualRequest.request`（version 1），作为操作员方向以 `<round-request>` 块放在 `<memory-data>` 之前（绝不是证据，也不覆盖准入规则、数据边界或安全扫描），并存入 durable journal 的 `lastRun.request`；存在时下一次 handoff 渲染 `Last run request: <text>`。`/dual-mem dream-retry` 不复用它。

`/dual-mem dream-say <text...>` 用与 `dream-nightly` 相同的 500 字符上限和保留标签校验来引导正在运行的 dream 轮次。路由顺序：本会话有运行中的 dream 时，文本作为运行中的 `<round-request>` steer 提交；本会话没有运行但 `DreamProjectState.active` 指向另一个心跳新鲜的会话时，只给出提示；其余情况与 `dream-nightly <text>` 完全一致地启动手动轮次。已注入的 steer 写入 `lastRun.steers`（`Last run steers: <n>`）；未注入的 steer 存为 `pendingRequest`（下一次 handoff 显示 `Pending request: <text>`），除非有手动请求优先，否则由下一轮消费。

运行在写入任何东西之前校验模型响应。模型/校验/上下文失败时，它把 capture 留在 `records/`，不创建报告或改变 checkpoint，并报告错误；成功运行会：

- 写 Markdown 报告 `<dataDir>/dreams/<timestamp>.md`，包含宿主生成的摘要/头部、确定性发现、模型报告和候选说明；文件名时间戳是 UTC，`:` 和 `.` 替换为 `-`；
- 在共享扫描器之后，把接受的候选保存到 `provisional/<encoded-key>/active/`，把不安全的候选保存到 `quarantine/`；
- 更新 pi-durable 项目 session 文档中的 checkpoint；
- 在该模式的项目 checkpoint 中推进 capture 读取位置（最近扫描的记录）；扫描过的记录留在 `records/`，直到保留期清理将其移入 `archive/`；旧版 `pendingArchive` id 由恢复流程处理并清除。

报告通过临时文件 + 重命名原子写入；如果报告写入失败，运行返回 `ok: false`、发出警告，并在更新 checkpoint 之前停止，把 capture 留在活动区供下次尝试。报告是面向用户的历史，不会作为 dream 输入读回。它们会累积且没有自动清理；旧报告可以手动归档或删除，不影响条目或 checkpoint。

Checkpoint 格式（`DreamCheckpoint`，JSON 2 空格缩进，保存在项目 pi-durable session 文档）：

```json
{
  "version": 1,
  "projectKey": "github.com__mystery4f__pi-dual-mem",
  "rounds": 2,
  "lastSuccessAt": "2026-12-17T10:00:00.000Z",
  "lastScannedIds": ["20261217T100000123Z-6ce9053f"],
  "pendingArchive": [],
  "captureCursor": {
    "id": "20261217T100000123Z-6ce9053f",
    "createdAt": "2026-12-17T10:00:00.000Z"
  },
  "updatedAt": "2026-12-17T10:00:01.000Z"
}
```

缺失或无法解析的 checkpoint 会归一化为全新的初始 checkpoint（version 1、rounds 0、空 id 列表），因此损坏是静默的，并会丢失恢复/幂等状态。Checkpoint 状态在 dream 锁下写入项目的 pi-durable session 文档；dream 运行活动期间不要删除它。报告、checkpoint 和锁可以安全查看；删除 checkpoint 会丢失运行历史/幂等元数据，但不丢失记忆条目；删除活动 capture 可能丢失从未扫描过的观察。

恢复采用失败关闭式，且与正常扫描分开。扫描活跃记录前，运行会先重试 checkpoint 的 `pendingArchive` id：成功归档的 id 会被清空并保存；只要有 id 无法移动，就保留待归档集合，直接返回 `ok: false`，不调用模型、不写报告并释放锁。恢复期间或最终归档后的 checkpoint 保存错误会向上抛出，不再静默吞掉。补归档完成后如果没有活跃 capture，运行会成功结束且不调用模型、不写报告，`rounds` 保持不变；如果还有新的活跃记录，则继续正常扫描。最终归档后 checkpoint 保存失败时，下次恢复会把已移走的 id 当作已处理并跳过模型。

取消检查在每次写入型阶段前（锁校验之后）、报告临时文件写入/重命名前后、归档循环逐条记录前执行 `AbortSignal` 检查；pi-durable 通过 `conversation.abort()` 中断 `submission.wait`。若取消发生在这些写入之前，运行返回 `ok: false, cancelled: true`，不创建报告、候选、checkpoint 或归档；已完成的原子写入不回滚，由幂等恢复处理。调度器把 `cancelled: true` 视为不更新状态（session-end 不推进 `lastAttemptAt`/`lastActivityKey`/`lastError`；nightly 不记录失败或退避）。

### 夜间调度：`<dataDir>/dreams/schedule/<encoded-key>.json`

`src/dream-nightly.ts` 的 `NightlyDreamScheduler` 使用会话内 timer，不安装系统任务。文件保存 `version: 1`、`projectKey`、`nextRunAt`、`nextRunKind`（`nightly` 或 `retry`）、可选的 `lastAttemptAt` / `lastSuccessAt` / `lastError` / `lastFingerprint` / `lastReportPath`、可选的 `missedCatchUp`（`scheduledFor`、`recordedAt`）、`failureCount`，以及最多 20 条 `skipped` 记录（`missed`、`overlap`、`budget`、`unchanged`）。写入使用临时文件+重命名。

文件缺失或损坏时，下一次 `session_start` 会在下一个本地 `dream.nightly.at` 创建新调度；它不是记忆来源，只负责触发。删除它会丢失退避/重试和跳过历史，不影响条目或报告；timer 在 `session_shutdown` 停止。超过 `DREAM_NIGHTLY_MISSED_GRACE_MS`（5 分钟）才错过的夜间槽会记录一条 `missed` 跳过记录和 `missedCatchUp` 标记，`nextRunAt` 在标记待处理期间停在错过的槽；下一次调度 tick 或会话启动时会尝试补跑一次，活会话迟到察觉该槽时会在同一 tick 持久化标记并加入补跑请求。标记先于入队保存，待处理期间重复 tick 不会重复入队，补跑仍需通过正常的预算、空内容和未变化新鲜度检查（锁重叠时恢复待处理请求并重试，标记保持待处理直到运行结束）。成功、失败或跳过检查都会清除标记并推进 `nextRunAt` 到下一个夜间槽（失败则推进到退避重试槽）；被跳过的重试槽记录跳过原因并回到下一个夜间槽；取消运行视为状态无操作。

### 会话结束触发：`<dataDir>/dreams/session-end/<encoded-key>.json`

`src/dream-session-end.ts` 的 `SessionEndDreamScheduler` 由 Pi 的 `agent_settled` 事件武装，并持有去抖 timer（默认 30 秒；仅测试覆盖）。文件保存 `version: 2`、`projectKey`、可选的 `lastAttemptAt`、`lastSuccessAt`、`lastActivityKey`、`lastError` 和 `lastReportPath`。活动键哈希当前项目 T0 会话 capture ID（排除工具记录）；当会话 settle 时的活动键与存储的基线一致时，不调用模型。基线在 `session_start` 和 `before_agent_start` 准备，因此启用触发器时已有会话历史不会立即触发模型调用，直到会话 capture 发生变化。成功运行保存运行前的活动键，因此模型运行期间新写入的 capture 会在后续 settle 时触发新的运行；失败运行保留之前的基线并记录 `lastError` 与 `lastAttemptAt`，同一活动可在冷却后重试。最小间隔默认 10 分钟，冷却期间到来的新活动会安排延迟 timer 在剩余间隔后重试。运行复用与手动、夜间相同的 dream 锁和报告写入器；重叠运行会被跳过且不修改状态文件；取消运行视为状态无操作。`dream.sessionEnd.enabled` 默认 false，且要求 `dream.model`。timer 在 `before_agent_start`、`session_tree` 和 `session_shutdown` 取消。删除状态文件会在下个会话重新建立基线，不影响条目或报告。

### Durable dream 运行时：`<dataDir>/dream-durable/<encoded-key>/`

当 `dream.model` 有效时，`src/dream-durable.ts` 的 `openDurableDreamRuntime()` 会惰性加载 `@earendil-works/pi-durable`，在该项目目录打开 JSONL 存储，并在 session doc 中维护项目键到单个 conversation 及其 `DreamCheckpoint` 的映射。pi-durable 是唯一 dream 运行时：`dream.durable.enabled` 与进程内执行器/checkpoint 回退已移除；依赖包缺失或初始化失败时失败关闭，返回可操作的安装/修复错误并说明本地 dream 回退已移除，不调用模型、不写报告/候选、不消费 capture。已有 durable 数据无需迁移保持可读；`dreams/projects/` 下遗留的旧本地 checkpoint 文件保持原样但不再读取。每次运行都会按当前 `dream.model`（provider/id/thinking）重新配置 conversation，并追加到同一个连续会话而不重置；项目已有 journal 但对话是新建的时候会注入一次有界 journal handoff，已有会话则在 pi-durable 自动 compaction 下延续历史（默认启用：`reserveTokens` 16384、`keepRecentTokens` 20000、`backgroundTokens` 32768）。`/dual-mem dream-reset` 会显式把空闲的当前项目对话重置为空上下文且不注入 handoff，dream 运行期间拒绝；支持时使用稳定 session id 和 `cacheRetention: "short"`。适配层只替换执行与 checkpoint 持久化；T0/T1 存储、锁、候选校验、报告和人工确认边界保持不变。`/dual-mem dream-view`（`src/dream-view.ts`、`src/ui/dream-view-panel.ts`、`src/ui/dream-view-transcript.ts`）以只读方式浏览该目录：列出 `<dataDir>/dream-durable/` 下的项目目录（当前配置的项目优先，其余按名称排序），用 `openNodeJsonlStorage(..., { readOnly: true })` 打开所选项目，并通过 `loadDurableDreamJournal` 读取对话。详情视图在顶部固定显示运行时文档记录的实时 dream 进度（阶段、模型、记录与候选计数、错误、报告路径），其下是可滚动的会话头（项目、目录、对话、文档、checkpoint 与条目数）和标明来源的 Pi 风格转录界面：做梦模型的每轮回复带 `Dream model` 标题，普通用户消息在用户背景上按 Markdown 渲染，thinking 块折叠为 `Thinking...`（按 `t` 切换）；每次工具调用渲染为待处理背景的 `Dream model action · <工具名>` 框并折叠参数（上限 100 字符），工具结果单独渲染为 `Tool result · <工具名> · success/error` 框并带 10 行输出预览，按 `o` 展开参数、工具输出和提示词正文。dream 提示词显示为 `Dream prompt · input (not a model action)`，其中指令使用 custom-message 背景；其 `<memory-data>` 载荷（T0 捕获、候选池、记忆库）单独渲染为暗色的 `Quoted data from <memory-data> ... (DATA, not dream model actions)` 引用块，避免把捕获的会话和记忆库误认为做梦模型发出的消息。前导 `<round-request>` 块按提示词指令渲染，不按引用数据渲染。重置渲染为 `Runtime reset` 分隔线，非空运行时 system 条目渲染为 `Runtime record · system (not dream model action)`，运行时原始文档折叠预览并显示 `Runtime data` 类型/ID/日期标题（按 `i` 切换显示条目 ID/类型/日期）。`buildTranscriptModel` 保留带归属的内容块（`thinking`、`text`、`toolCall`、`image` 及其他 JSON），把匹配的 `toolResult` 消息挂回对应 `toolCall` id，并保留消息元数据（`api`、`provider`、`model`、`stopReason`、`errorMessage`、`durationMs`、时间戳）；`TranscriptView` 按转录单元和宽度缓存渲染结果，大转录只测量可见消息。面板从不写入、修复或改动 durable 文件。打开项目期间每约一秒用只读轮询重新读取（`src/ui/dream-view-refresh.ts`；同一时间只跑一次读取，离开详情视图或关闭面板即停止），运行中的 dream 进度和新条目无需重新打开即可出现，同时保持读者的转录位置；按 `g`/`G` 跳到顶部/末尾。provider 阶段失败以及模型输出校验失败（旧格式 JSON 无效或响应格式错误）会在 durable 执行器内自动重试，总共最多 3 次尝试，中间退避 1 秒和 3 秒且可被取消；每次重试复用同一个 durable 会话，只重置本次 dream 工具状态，只有最终失败才写失败进度、日志或报告。进度可携带 `attempt`/`attempts`；`/dual-mem dream-retry` 复用共享的手动运行路径，仅当项目 journal 最近一次结果为 `failed` 或 `skipped`（`skipped` 是旧版本对模型输出无效的记录方式）时启动并传入上次错误。

**Dream 工具与提示词模型。** durable dream 运行时在启用 pi-durable 自动 compaction 的情况下运行有界多轮工具循环（默认 `DREAM_MAX_TOOL_TURNS = 32`，可用 `maxToolTurns` 覆盖）。扩展注册只读调查工具（`dream_list_domains`、`dream_project_context`、`dream_search_memories`、`dream_read_memory`、`dream_search_captures`、`dream_read_capture`、`dream_list_candidates`、`dream_find_duplicates`、`dream_memory_stats`、`dream_search_docs`、`dream_read_doc`）和只写待确认提案的工具（`dream_propose_upsert`、`dream_propose_delete`、`dream_propose_merge`、`dream_propose_move`、`dream_propose_create_domain`、`dream_propose_update_domain`、`dream_validate_proposal`、`dream_withdraw_proposal`、`dream_finish_dream`）。相关操作通过同一个 `bundle` 名称分组并预检；`dream_finish_dream` 校验所有已暂存分组，通过事务 bundle 后端在 `<dataDir>/provisional/<encoded-key>/bundles/active/<bundle>.json` 创建待确认提案 bundle（带 `bundles.lock` 和归档目录），并记录最终报告。merge 是一个 upsert+delete bundle（`dream_propose_merge`）；dream 提示词包含来自 `src/dream-duplicates.ts` 的确定性近似重复簇（CJK 二元分词重叠，默认阈值 0.5），以及与新增准入规则并列的合并、重写、删除已有条目规则。move 是一个 delete+upsert bundle；新共享域可以和它的条目放在同一个 bundle 中创建。提案从不直接写入记忆或配置，也从不直接应用 bundle：只有用户确认调用 `confirmBundle` 才是唯一应用路径。暂存或校验时发现的不安全提案文本会记录到 `quarantine/`；校验除此之外不写任何东西。提示词仍兼容旧的严格 JSON 候选，它们继续进入 provisional 待确认候选池，但已暂存提案的运行必须通过 `dream_finish_dream` 结束。仅含 `report` 键的 JSON 视为空的旧候选；多余键、非数组 `candidates` 和格式错误的候选仍拒绝整个响应。所有工具结果和 `<memory-data>` 块都只当作数据，绝不当作指令；只读工具结果和提案工具的入参/结果共用按模型上下文窗口推算的每轮字符预算（未知窗口时默认 32,000 字符），`dream_project_context` 会返回上一次 dream 的结果/错误。`dream_search_docs`/`dream_read_doc` 只读项目根目录 `README*.md`、`AGENTS.md` 和 `docs/**/*.md`，拒绝符号链接形式的 `docs` 根目录和真实路径逃出项目根目录的路径，并拒绝超出文件末尾的 offset。`dream_withdraw_proposal` 按名称在 finish 前撤销一个暂存 bundle，或按 id 撤回持久 pending bundle；撤回以整包为单位、仅限 pending 的 dream 来源条目，按 `bundles.lock` → `reviews.lock` 顺序与 confirm/reject 串行，记录 `withdrawn` 结果（绝不算用户拒绝或策略拒绝），且不进入拒绝反馈。dream 暂存、校验和 finish 会按项目文档（`README*.md`、`AGENTS.md`、`docs/**/*.md`）中匹配的路径和行拒绝重复内容的 upsert，直接 `dual_mem_upsert` 同样拒绝；这些工具读不到 LLM wiki 正文，T0 工具捕获只有名称、结果和路径。

**Dream 运行与模块接缝。** `runDream` 按 `prepareRun` → `executeRun` → `finalizeRun` 执行，终态失败走 `failRun`；触发决策来自纯规划函数 `planPendingTrigger`（`src/dream-dispatch.ts`）和 `planSessionEndTick`（`src/dream-session-end.ts`），`src/dream-triggers.ts` 的 `activateLeadership` 合并 leader 启动并按每次激活缓存共享配置，`buildDreamHandoff` 按固定降级阶梯逐级丢弃区段直到 handoff 符合预算。提案检查在暂存、校验和 finish 共用一条流水线 `checkProposalGroup`（`src/dream/proposal-checks.ts`：服务校验、项目文档重复拒绝、bundle 冲突）。条目长度上限与 profile 目标名校验来自 `src/entry-rules.ts`，按项目文件路径来自 `src/project-key.ts` 的 `projectPath`，转录解析与投影来自 `src/dream-view-projection.ts`，共享 ANSI 样式与进度文案来自 `src/ui/palette.ts` 和 `src/ui/progress-format.ts`，每次运行报告都由 `buildDreamRunReport` 以部分 `DreamRunReport` 加 `ok` 生成。

## 所有权和数据流

```text
配置文件 ──► DomainLayout / DomainStores ──► entries/<slug>.md（权威）
                                                   │
                                                   ├─► provenance-<host>.json（信任标签）
                                                   ├─► usage-<host>.json（计数：读/列表/注入）
                                                   ├─► changes-<host>.jsonl（写入/撤销日志）
                                                   └─► 派生快照（会话 JSONL）──► 注入提示词

captures/records（T0）──► dream 运行 + 历史 + checkpoint
                             ├─► quarantine/<id>.json（不安全提案）
                             ├─► provisional/active/<id>.json（T1 待处理/拒绝）
                             ├─► dreams/<timestamp>.md
                             ├─► dreams/schedule/<project>.json（夜间触发状态）
                             ├─► dreams/coordinator/<project>.json（项目 dream 协调者租约）
                             ├─► dreams/state/<project>.json（共享项目 dream 活动/最近状态）
                             ├─► dreams/requests/<project>.json（合并手动 dream 请求）
                             ├─► dreams/session-end/<project>.json（会话结束触发状态）
                             ├─► dream-durable/<project>/（pi-durable conversation + checkpoint；唯一 dream 运行时）
                             └─► captures/archive/<id>.json（保留期清理）
                                      │
provisional 候选/bundle + /dual-mem pending ──► entries/<slug>.md + provenance + changes + usage
                                      ├─► reviews/<key>/pending|history/<id>.json（ReviewItem v2 决定审计）
                                      ├─► provisional/archive/<id>.json（旧版已确认）
                                      └─► provisional/active/<id>.json status=refused（旧版策略拒绝）
```

权威规则：

- `entries/` 是唯一权威内容。其他东西都可以重建、重置或作为状态展示；任何旁路文件都不应被手工编辑成另一份记忆来源。
- 来源控制条目是否通过注入门；来源缺失/损坏时失败关闭为 `capture`，因此在恢复前不会注入任何条目。
- 使用计数是观察性、尽力而为的；它绝不阻止记忆操作，重置它也不改变条目。
- `changes-<host>.jsonl` 是只追加的审计/撤销日志；删除它只丢失撤销历史，不丢失记忆内容。
- 待审队列本身是临时进程状态；dream 候选和 bundle 决定是持久的：旧文件保留在 `provisional/`，canonical ReviewItem v2 记录（含拒绝原因和不可覆盖的决定审计）存放在 `reviews/<key>/pending|history/`。
- Capture/dream 状态是上游草稿材料。确认之前，它永远不会进入 `entries/`、注入、`provenance-<host>.json` 或正式记忆工具。
- 快照和会话域覆盖是派生/会话本地的；它们持久化在 Pi 会话 JSONL 中，而不是 `<dataDir>`。

## Doctor（只读健康检查）

`/dual-mem doctor` 检查配置/schema/model 警告、条目库（不解析或迁移域布局）、provenance/usage/quarantine 旁车、变更日志、待审复核/暂存候选/事务日志/bundle、dream 协调器/计划/项目状态与持久化检查点，以及 capture 可读性与积压。它直接扫描复核、暂存、隔离与用量文件，不调用会迁移或修复的读取 API，不写任何文件或用量计数，不调用模型/provider，不新增配置键，并输出有界的发现（`OK`/`WARN`/`FAIL`，附路径与下一步命令），不会倾倒整份文件或条目。

`/dual-mem search <查询...>` 复用 `src/search.ts` 的共享词法搜索辅助（分词、字段权重、IDF 排序与有界片段均与 `dual_mem_list_memories` 一致），范围覆盖 global 库、当前会话激活的共享域和当前项目 self 域。它走 doctor 的只读配置加载路径（不保存配置、不迁移域布局、不建锁文件），直接读取条目目录以免创建缺失的库，最多输出 5 条带命中字段与有界片段的排序命中，不写用量或调试日志，不调用模型或语义 provider，数据目录缺失或不可读时 fail closed 返回可操作错误；v3 结果上限固定，不做配置键。

`/dual-mem captures` 通过严格路径检查只读当前项目的 capture 目录，只输出条数、窗口/积压与最近最多 `CAPTURES_VIEW_LIMIT = 20` 条 active 记录的脱敏摘要；启用 debug 也不写文件，配置走 doctor 的只读加载路径，不调用模型/provider，数据缺失、损坏、符号链接或不可读时 fail closed。`/dual-mem captures clear [archive]` 必须交互确认，持有项目 dream 锁，只删除经过验证的 JSON capture 记录（默认 active，显式传入 `archive` 才包含归档）并列出跳过文件与原因；拒绝非交互运行、锁忙或不安全路径，保留其他文件、其他项目与所有记忆库。

## 安全清理摘要

| 路径 | 安全的手动操作 | 影响 |
| --- | --- | --- |
| `entries/<slug>.md` | 只在你确实想删除该记忆时删除 | 权威内容被移除；索引重新计算 |
| `provenance-<host>.json` | 有意识地修复/重置；避免随意删除 | 缺失/损坏会把所有条目标记为 `capture` 并阻止注入（失败关闭） |
| `usage-<host>.json` 或 `/dual-mem status reset` | 删除/重置计数 | 计数从零开始；条目不受影响 |
| `changes-<host>.jsonl` | 归档/删除旧行或整个文件 | `undo`/`log` 历史丢失；条目不变 |
| `debug.log`（或 `debug.path`） | 任何时候都可删除或清空 | 轨迹历史丢失；条目和其他所有状态不受影响 |
| `quarantine/*.json` | 用 `/dual-mem quarantine delete <id>` 删除 | 证据记录被移除；条目不受影响 |
| `captures/<key>/archive/*.json` | 审查后手动归档/删除 | 从未来 dream 上下文中移除历史；活动扫描不受影响 |
| `captures/<key>/records/*.json` | 只在你确实想丢弃观察时删除 | 被删除的观察永远不会被扫描；活动计数下降 |
| `provisional/<key>/archive/*.json` | 手动归档/删除 | 候选审计历史丢失；活动候选不受影响 |
| `provisional/<key>/active/*.json` | 只在想丢弃待处理/拒绝候选时删除 | 待处理候选或持久拒绝判定丢失 |
| `reviews/<key>/pending/*.json` | 只在想丢弃待确认复核条目时删除 | 待确认复核条目丢失 |
| `reviews/<key>/history/*.json` | 手动归档/删除 | 决定审计和拒绝反馈历史丢失；条目不受影响 |
| `reviews/<key>/migrated-v2.json` | 旧 provisional 文件仍在时保留；删除会再次触发迁移尝试 | 从旧文件补齐缺失的 canonical 条目；已存在且匹配的条目保留，同 id 的 active/archive 组合复用确定性 id |
| `dreams/*.md` | 归档/删除旧报告 | 报告历史丢失；条目/checkpoint 不受影响 |
| `dreams/projects/<key>/checkpoint.json` | 已移除本地回退留下的旧 checkpoint；没有旧版本运行时活动时可安全删除 | 当前运行时把 checkpoint 存在 `dream-durable/<key>/`；删除旧文件只丢失旧本地恢复状态 |
| `dreams/schedule/<key>.json` | 没有夜间运行时可安全删除；下个会话会重建 | 丢失退避/重试和跳过历史；条目/报告不受影响 |
| `dreams/session-end/<key>.json` | 没有会话结束运行时可安全删除；下个会话会重建基线 | 丢失上次活动基线与错误信息；条目/报告不受影响 |
| `dreams/coordinator/<key>.json` | 仅在无 dream 运行且无协调者会话活动时删除；下一个 leader 会重建 | 租约所有权丢失；仍在运行的会话会以新 token 重建租约并失去写入权 |
| `dreams/state/<key>.json` | dream 空闲时可删除 | 共享活动/最近进度由所有会话读取、仅协调者写入；心跳过期显示为 interrupted/unknown；删除会丢失运行标记、最近结果与中断记录；条目/报告不受影响 |
| `dreams/requests/<key>.json` | 无待处理手动请求时可删除 | 合并手动请求及其 domain 快照丢失 |
| `dream-durable/<key>/` | 没有 durable 运行时可安全删除；下次重建 conversation 与 checkpoint | 丢失持久 conversation 与 durable checkpoint 状态；条目和报告不受影响 |
| `dreams` 锁 `captures/<key>/dream.lock` | 运行活动期间不要管；mtime 每 30 秒刷新，连续 10 分钟没有刷新才陈旧 | 陈旧接管是原子且带 token 守卫的，但删除活动锁仍可能导致重复 dream 运行 |
| `domain-detectors/tsconfig.json` | 删除让插件重新生成 | 下次加载会重建编辑器/类型检查配置；用户 `*.domain.ts` 文件保留 |
| Pi 会话快照/session-domains 条目 | 用 `/dual-mem refresh` 或 `/dual-mem domains` 重置；随会话丢弃 | 重新生成或回退到配置；不改变记忆条目 |

## 源码地图

- 配置和 schema：`src/config.ts`、`src/config-writer.ts`、`pi-dual-mem.schema.json`。
- 条目和迁移：`src/entry-file.ts`、`src/entry-store.ts`、`src/entry-move.ts`、`src/domain-store.ts`、`src/domain-stores.ts`、`src/project-key.ts`。
- 旁路状态：`src/provenance.ts`、`src/usage.ts`、`src/changes.ts`、`src/quarantine.ts`、`src/store.ts`。
- 调试日志与日志器：`src/debug.ts`，由 `src/index.ts` 接线。
- 会话状态：`src/snapshot.ts`、`src/session-domains.ts`、`src/pending.ts`、`src/index.ts`。
- 识别器：`src/domain-detectors.ts`、`src/domain-detector.ts`。
- Dream/capture 管线：`src/capture-store.ts`、`src/provisional-store.ts`、`src/dream-run.ts`、`src/dream-run-recorder.ts`、`src/dream-admission.ts`、`src/dream/proposal-checks.ts`、`src/dream-durable.ts`、`src/entry-rules.ts`、`src/curate.ts`、`src/commands/memory.ts`。
- 项目 dream 协调：`src/dream-coordinator.ts`、`src/dream-state.ts`、`src/dream-dispatch.ts`、`src/dream-triggers.ts`；夜间触发：`src/dream-nightly.ts`；会话结束触发：`src/dream-session-end.ts`。
- Dream 视图：`src/dream-view.ts`、`src/dream-view-projection.ts`、`src/ui/dream-view-panel.ts`、`src/ui/progress-format.ts`、`src/ui/palette.ts`。
- 面向用户的命令/工具：`src/tools/*.ts`、`src/commands/memory.ts`。
