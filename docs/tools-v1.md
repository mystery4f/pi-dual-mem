# pi-dual-mem 工具契约（v1）

模型侧工具使用 `dual_mem_` 前缀，描述与参数说明全部英文。用户提供的 `upsert_memory` / `delete_memory` 是起点；下面是在它之上补上我们已定设计后的完整契约。

## 与原 schema 的差异

| 原 schema | 缺口 / 冲突 | 结合后的做法 |
| --- | --- | --- |
| `upsert_memory`、`delete_memory` | 名称没有 `dual_mem_` 前缀 | 改为 `dual_mem_upsert`、`dual_mem_delete` |
| 中文描述 | 用户要求工具描述英文 | 全部英文；仓库文档保持中文 |
| `scope`、`category`、`content`、`replaces` | 已覆盖主要写入意图 | 原样保留；`category` 进入存储与注入分组 |
| 没有读取入口 | 模型只能看见系统提示里的快照；用户问“你记得什么”时无法按作用域精确取回 | 增加 `dual_mem_read`（只读，scope 可选） |
| 没有歧义处理 | `replaces` / `query` 命中多条时无法安全执行 | 唯一子串匹配；零条或多条返回候选列表，文件不变 |
| 没有容量规则 | 可能无限增长 | 按作用域字符上限，超限拒绝写入（ADR-0007） |
| 没有项目身份 | 不同仓库会串记忆 | 项目键按 git remote 归一化（ADR-0005） |
| 没有注入与快照 | 记忆无法进入系统提示、会话缓存不稳定 | 固定 section + 会话冻结快照（ADR-0003/0004） |
| 没有人工查看 | 用户无法直接看文件 | `/dual-mem status`、`/dual-mem show` + 伴生技能 |
| 没有跨库搬移 | 只能先写目标再删源，失败会留下重复或缺失 | 增加 `dual_mem_move`，先写目标、成功后再删源，失败回滚目标（ADR-0010） |
## `dual_mem_upsert`

写入或更新一条长期记忆。`replaces` 存在时按唯一子串找到旧条目并原位替换；不存在时追加新条目。`content` 必须是一行文本，最多 500 字符，插件会把换行折叠为空格。`replaces` 去首尾空白后匹配正文，空串直接拒绝，区分大小写；命中零条或多条时拒绝，返回带序号的完整候选列表，文件不变。写入前还会执行新会话准入校验与文档查重：字段含日期、会话叙事或记录标签，或内容已见于仓库 README、AGENTS.md、docs 时拒绝；仓库文档或 LLM wiki 已记录的事实不进记忆。

```json
{
  "name": "dual_mem_upsert",
  "description": "Save or update a long-term memory. Call this when you find a valuable personal coding preference (global) or a current codebase's architecture, decisions, conventions, gotchas, or workflows (project).",
  "parameters": {
    "type": "object",
    "properties": {
      "scope": {
        "type": "string",
        "enum": ["global", "project"],
        "description": "Memory scope: 'global' for personal development preferences and standards shared across all repositories; 'project' for architecture, conventions, and business context specific to the current repository."
      },
      "category": {
        "type": "string",
        "enum": ["preference", "architecture", "decision", "convention", "gotcha", "workflow"],
        "description": "Memory category: preference (personal preference), architecture (stack and architecture), decision (stage decisions and decision pointers), convention (code style and conventions), gotcha (bugs and pitfalls), workflow (build, deploy, or test commands)."
      },
      "content": {
        "type": "string",
        "description": "A distilled, atomic memory. Keep it concise and factual; no transient conversation filler.",
        "maxLength": 500
      },
      "replaces": {
        "type": "string",
        "description": "Optional. If this memory replaces or corrects an existing entry, provide a distinctive keyword or phrase from the old entry. Leading/trailing whitespace is ignored; matching is case-sensitive and matches content only."
      }
    },
    "required": ["scope", "category", "content"]
  }
}
```

## `dual_mem_delete`

删除一条记忆。`query` 去首尾空白后匹配正文，空串直接拒绝，区分大小写；命中零条或多条时拒绝，返回带序号的完整候选列表，文件不变。

```json
{
  "name": "dual_mem_delete",
  "description": "Delete an outdated, incorrect, or explicitly forgotten memory.",
  "parameters": {
    "type": "object",
    "properties": {
      "scope": {
        "type": "string",
        "enum": ["global", "project"],
        "description": "Memory scope: 'global' for personal preferences shared across all repositories; 'project' for conventions specific to the current repository."
      },
      "query": {
        "type": "string",
        "description": "Distinctive keyword or phrase of the memory to delete. Leading/trailing whitespace is ignored; matching is case-sensitive and matches content only."
      }
    },
    "required": ["scope", "query"]
  }
}
```

## `dual_mem_move`

把一条记忆从一个作用域搬到另一个作用域。`query` 与 delete 相同：去首尾空白后按唯一子串匹配源库正文；源库必须唯一命中，目标库已有完全相同内容时拒绝。先写目标库，目标成功后再删源条目；源删除失败时回滚目标写入。v1.1 新增（ADR-0010）。

```json
{
  "name": "dual_mem_move",
  "description": "Move one long-term memory between the global and project stores. Use when a fact belongs in the other scope; the target is written first and the source is removed only after it succeeds.",
  "parameters": {
    "type": "object",
    "properties": {
      "from": {
        "type": "string",
        "enum": ["global", "project"],
        "description": "Source scope."
      },
      "to": {
        "type": "string",
        "enum": ["global", "project"],
        "description": "Target scope; must differ from from."
      },
      "query": {
        "type": "string",
        "description": "Distinctive keyword or phrase of the memory to move. Leading/trailing whitespace is ignored; matching is case-sensitive and matches content only."
      }
    },
    "required": ["from", "to", "query"]
  }
}
```

## `dual_mem_read`

只读查询。`scope` 省略时返回两个作用域；结果按 `preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow` 分组，并带当前用量与上限。
结果头部的 `Project memory (<path>)` 给出 `MEMORY.md` 的绝对路径；项目记忆明细的 `notes/` 用它定位。

```json
{
  "name": "dual_mem_read",
  "description": "Read stored long-term memory. Use when the user asks what you remember, or before a replacement when the exact wording is unclear.",
  "parameters": {
    "type": "object",
    "properties": {
      "scope": {
        "type": "string",
        "enum": ["global", "project"],
        "description": "Optional. Omit to read both scopes."
      }
    }
  }
}
```
## 写入行为

- 写入直接在目标文件写盘；v3 起条目为 `entries/<slug>.md`，不保留自动 `.bak` 备份，`/dual-mem status` 也不显示备份路径。
- 每个 `MEMORY.md` 使用同目录 `.lock`，采用 `proper-lockfile` 语义：等待 2 秒，超过 10 秒视为残留锁；超时返回“另一个会话正在写，稍后重试”，文件不变。
- 数据目录或文件不可读时，四个工具都返回 `E_MEMORY_UNAVAILABLE`，附路径与修复提示，不写盘；注入侧按空库处理。
- 文件读写一律 UTF-8 无 BOM、LF；读入接受 CRLF 并归一化，拒绝 UTF-16 并提示转 UTF-8。
- `content` 折叠为单行，最多 500 字符；成功写入或删除后，工具返回与卡片注明“下个新会话或压缩后生效”。
- `replaces` 与 `query` 去首尾空白后为空直接拒绝；匹配区分大小写，只匹配正文；候选返回序号加完整条目，序号只给人看，重试仍用子串。

- v1.1 写入策略：`writePolicy.global` / `writePolicy.project` 取 `auto` / `confirm` / `off`，默认 `auto`；`off` 拒绝写入，`confirm` 返回待确认 id 且不落盘，`/dual-mem confirm <id>` 才执行。
- 每次成功 upsert / delete / move 追加一条 `changes.jsonl`，记录带 `storePath`（写到哪个 `MEMORY.md`）；`/dual-mem log [n]` 读取最近记录，`/dual-mem undo` 反向执行最近一条未被撤销、且属于当前工作区的写入并追加 `undo` 记录。
- 条目日期存放在同目录 `MEMORY.md.dates.json`，不计入字符上限；`/dual-mem show` 有日期时显示“记录 / 更新”，旧条目显示“未知”。

## 卡片展示

四个工具都注册 `renderCall` 与 `renderResult`，并设置 `renderShell: "self"`，由 `src/ui/memory-card.ts` 的共用组件画卡片（ADR-0008）。不渲染默认 JSON 参数块。

- 首行：工具名 + `scope` 徽标 + `category` 徽标。`dual_mem_delete` 没有 category 参数，显示“按关键词匹配”，成功结果再补命中条目的类别；`dual_mem_read` 省略 scope 时显示 `both`；`dual_mem_move` 显示 `from→to`。
- 正文：`dual_mem_upsert` 显示 `content` 首行，有 `replaces` 时加一行“替换：<关键词>”；`dual_mem_delete` 显示 `query`；`dual_mem_read` 显示条目数与当前用量；`dual_mem_move` 显示 `query` 与目标作用域。
- 展开：显示完整内容、完整命中列表、候选列表和错误原因；默认只显示摘要。
- 颜色：`global` 用 accent，`project` 用 success，`both` 用 muted；category 按固定的六色映射，边框用 border。
- 卡片只影响 TUI 展示，不改变参数、存储与注入；不是独立面板、悬浮层或快捷键入口。
### 卡片草图

```text
╭─ dual_mem_upsert ───────────────────╮
│ [global] [preference]               │
│ Use pnpm for all package operations.│
│ ✓ saved · 1,204 / 8,000 chars       │
╰─────────────────────────────────────╯
```

```text
╭─ dual_mem_delete ───────────────────╮
│ [project] 按关键词匹配               │
│ "report API 202"                    │
│ ✓ deleted · gotcha                  │
╰─────────────────────────────────────╯
```

```text
╭─ dual_mem_read ─────────────────────╮
│ [both] 12 条 · 1,204 / 20,000 字符  │
│ global 8 · project 4                │
╰─────────────────────────────────────╯
```

## 条目格式

两个作用域都使用 Markdown 列表行，一行一条：

```text
- [preference] Use pnpm for all package operations.
- [gotcha] The report API returns a 202 before the export file exists.
```

`category` 原样写入方括号；注入时按 `preference`、`architecture`、`decision`、`convention`、`gotcha`、`workflow` 的固定顺序分组。用户可以直接编辑这些行。

## 不注册的工具

- **`dual_mem_search`**：v1 没有语义或关键词搜索，全文注入与 `dual_mem_read` 足够。
- **`dual_mem_clear`**：删除应逐条确认，批量清空不在 v1。
- **独立的 `dual_mem_replace` / `dual_mem_add`**：`upsert` 用一个 `replaces` 同时覆盖两种意图。
