# pi-dual-mem 范围（v1.2）

v1.1 之后的增量范围。v1 与 v1.1 的功能见 `docs/scope-v1.md`、`docs/scope-v1.1.md`；本文件只列 v1.2 新增能力、边界和验收线，决策依据见 ADR-0014。

## 已定前提

- 只改文档与注入提示词；不改存储格式、工具、注入快照与容量。
- 项目记忆条目是概述；明细可选，放在项目记忆目录的 `notes/` 下。
- notes 是本地文件，不提交、不同步。
- wiki 插件、页面与规则不动；notes 是项目记忆唯一的明细存储。
- 不加 `dual_mem_note` 工具；agent 用 `dual_mem_read` 的头部路径定位，用普通文件工具读写。

## 做（v1.2）

| 能力 | 边界 |
| --- | --- |
| 注入规则 | `MEMORY_GUIDANCE` 加一条：条目是概述；有值得留下的明细时写 `notes/<slug>.md`，条目末尾写相对路径；简单记忆不建 note；目录从 `dual_mem_read` 头部取；不写绝对路径 |
| 伴生技能 | `skills/pi-dual-mem/SKILL.md` 加完整约定：目录、触发、命名、内容、链接、生命周期、Windows 路径 |
| note 布局 | `<项目记忆目录>/notes/<slug>.md`；slug 小写 kebab-case ASCII；一条记忆一个主 note，多个时先建 `<slug>-index.md` |
| 生命周期 | 删除条目保留 note；note 缺失只报告，不改条目、不静默重建；插件不解析、不备份、不加锁、不注入、不计入 12,000 字符 |
| 试点 | WindInput 两条：日志布局与 PR 步骤写入 notes，条目改成概述 + 相对路径；简单记忆不建 note |
| 文档 | ADR-0014、本文件、`GLOSSARY.md`、`docs/tools-v1.md`、`docs/scope-v1.md` 的“暂缓”同步、`.pi-plugin-chain-state.md` 的 Decisions/Backlog |

## 不做（v1.2）

| 能力 | 理由 |
| --- | --- |
| `dual_mem_note` 工具 | 先用 `dual_mem_read` 路径 + 普通文件工具；试点出现写错目录、覆盖或忘链接再另开 |
| 解析、索引、备份、加锁 notes | notes 是普通文件；插件只负责 `MEMORY.md` 的写入安全 |
| notes 进入注入或容量 | 明细不占每轮提示词，也不占 12,000 字符；条目链接本身算 500 字符 |
| 每条记忆都建 note | 用户明确：简单记忆只留概述；不以 500 字符或条数作为触发 |
| wiki 链接或 wiki 页面 | 写工具只写当前 active vault；用户否决双轨，wiki 不动 |
| 自动删除 note | 删除记忆条目保留 note；需要清理时由用户决定 |

## 验收线

- `MEMORY_GUIDANCE` 含项目记忆明细规则；`npm run check:english` 与 `npm run verify` 通过；`test/integration/loader.test.ts` 仍以 `MEMORY_GUIDANCE` 作为 `dual-mem-guidance` 段。
- 一句话的简单项目记忆保存后没有 `notes/` 文件；带日志布局或步骤的记忆保存后，`notes/<slug>.md` 出现在项目记忆目录下，条目末尾是相对路径，`dual_mem_read` 能读到该条目。
- 同一条记忆第二次写入不会新建第二个 note；多个明细先建 `<slug>-index.md`。
- 删除记忆条目后 note 仍在；把 note 移走后 `dual_mem_read` 只显示条目，agent 报告缺失，不改条目。
- 文档中的路径用 `~/...` 或 `<项目记忆目录>`，不写具体的家目录绝对路径；Windows 上从 `dual_mem_read` 头部取实际路径。
- `npm run verify` 退出码 0。
