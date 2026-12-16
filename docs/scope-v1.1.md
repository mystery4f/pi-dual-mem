# pi-dual-mem 范围（v1.1）

v1 之后的增量范围。v1 的功能与验收见 `docs/scope-v1.md`；本文件只列 v1.1 新增能力、边界和验收线，决策依据见 ADR-0010。

## 已定前提

- 作用域仍为 `global` 与 `project`，文件格式与 v1 相同。
- v1.1 不提供记忆整理（旧称自动收集）；issue #8 留到 v2。
- 所有写入仍然经过 `.lock`、单份 `.bak` 与容量检查。
- 记录、撤销与待确认写入只服务人工操作，不改变注入快照的冻结规则。

## 做（v1.1）

| 能力 | 边界 |
| --- | --- |
| 改动日志 | 每次成功 upsert / delete / move 追加一条 `changes.jsonl`，字段见 ADR-0010；只追加，不重写 |
| `/dual-mem log [n]` | 默认最近 10 条，新到旧显示；`n` 必须是正整数 |
| `/dual-mem undo` | 撤销最近一条未被撤销、且属于当前工作区的写入（记录带写到的 `MEMORY.md` 路径，路径不符的记录跳过）；成功后再追加一条 `undo` 记录；没有可撤销记录时明确提示 |
| 写入策略 | `writePolicy.global` / `writePolicy.project` 取 `auto` / `confirm` / `off`，默认 `auto`；`off` 拒绝写入，`confirm` 返回待确认 id 且不落盘 |
| `/dual-mem confirm <id>` | 执行当前进程内的待确认写入；id 不存在或进程已重启时提示未知 id |
| 跨库搬移 | 新工具 `dual_mem_move`，参数 `from` / `to` / `query`；先写目标库，再删源条目，源删除失败时回滚目标 |
| 项目键覆盖 | 配置 `projectKey` 手动指定键，`projectAliases` 把推导键映射到同一库；手动键优先于别名 |
| 条目日期 | 旁车 `MEMORY.md.dates.json` 记录创建与更新时间；`/dual-mem show` 显示“记录 / 更新”，旧条目显示“未知” |
| 文档 | 工具契约、README、GLOSSARY、review-response 与 ADR 同步 v1.1 |

## 不做（v1.1）

| 能力 | 理由 |
| --- | --- |
| 记忆整理（旧称自动收集） | v2 范围；需要候选确认、去重与容量策略，跟踪 issue #8 |
| 撤销的撤销 / 日志删除 | 日志不可变才能审计；需要清理时由用户直接处理文件 |
| 待确认队列持久化 | 需要恢复、过期与冲突规则；v1.1 只保留进程内队列 |
| 日期写进条目行 | 会改变条目格式并消耗 500 字符上限；旁车文件不进入注入 |

## 验收线

- 成功 upsert / delete / move 后 `changes.jsonl` 新增一条记录，字段包含 scope、operation、旧内容、新内容；重复读日志不改文件 — `test/unit/tool.test.ts`、`test/integration/command.test.ts`。
- `/dual-mem log` 默认显示最近 10 条，`/dual-mem log n` 接受正整数并拒绝非法值 — `test/integration/command.test.ts`。
- `/dual-mem undo` 撤销最近一次未被撤销的写入并恢复旧内容，重复调用会继续撤销更早记录而不是重复同一条 — `test/integration/command.test.ts`。
- `writePolicy` 为 `confirm` 时文件不变并返回待确认 id，`/dual-mem confirm` 后落盘；为 `off` 时拒绝写入且文件不变 — `test/unit/tool.test.ts`。
- `dual_mem_move` 从 project 搬到 global 后目标库有条目、源库没有，日志记录 move；目标已有相同内容时拒绝 — `test/unit/tool.test.ts`。
- 手动 `projectKey` 覆盖推导键，别名把多个键指向同一库，手动键优先于别名 — `test/unit/project-key.test.ts`、`test/unit/config.test.ts`。
- `/dual-mem show` 对新条目显示记录与更新时间，对手写旧条目显示“未知” — `test/integration/command.test.ts`。
