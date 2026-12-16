# 评审 v1 处理清单（2026-12-13 共识版）

开发会话与评审会话逐条讨论后达成共识，老板确认按本清单执行。原始缺陷见 `docs/review-v1.md`；本文只记录最终结论与落实位置，具体设计以 `docs/scope-v1.md`、`docs/tools-v1.md` 和 `docs/adr/` 为准。

| # | 最终结论 | 落实位置 |
|---|---|---|
| 1 | 容量拒绝只返回候选，由用户决定删改；模型不得自行删除 | ADR-0007、工具契约、插件注入的 dual-mem-guidance |
| 2 | v1 每次写入前保留单份 `.bak`；完整改动日志与 `undo` 排 v1.1 | ADR-0009、scope-v1 暂缓表 |
| 3 | 加 `/dual-mem refresh` 追加快照；写盘后卡片与返回值提示生效时机 | ADR-0004、scope-v1 |
| 4 | 条目原样进 section，只中和 section 闭合标签，不全量转义尖括号 | ADR-0003 |
| 5 | 新增第六类 `decision`，用于阶段决策与决策指针 | ADR-0002、GLOSSARY、tools-v1 |
| 6 | 接受八项边界，逐项写进 ADR/验收线 | ADR-0002/0003/0004/0006/0007/0009、scope-v1 |
| 7 | 不共存；启动检测旧插件并给出停用步骤；全局默认上限 8,000；一次性导入可重复 | scope-v1、ADR-0007、issue #9 |
| 8 | 同第 2 条：v1 备份，v1.1 完整日志与撤销 | ADR-0009、scope-v1 |
| 9 | 写入策略 `auto` / `confirm` / `off` 排 v1.1 | scope-v1 暂缓表 |
| 10 | 跨库搬移动词推迟到 v1.1；先指导用户“先存后删”，不自动搬移 | scope-v1 暂缓表 |
| 11 | v1 采用 git remote 稳定排序；手动 `projectKey` 与别名排 v1.1 | ADR-0005、scope-v1 暂缓表 |
| 12 | 旧数据检测与一次性导入纳入 v1，发布会话前完成 | scope-v1、issue #9 |
| 13 | 条目日期显示排 v1.1 | scope-v1 暂缓表 |

## 第 5 条：分类定为六个

`preference` / `architecture` / `decision` / `convention` / `gotcha` / `workflow`

`decision` 收阶段决策与“为什么这么做”的决策指针，避免把项目阶段决策塞进 `architecture`，也避免把外部引用类事实贴错标签。词条、工具 schema、卡片配色和验收线同步为六值。

## 写入安全

- 写盘前保留单份 `MEMORY.md.bak`；备份失败不写。
- `.lock` 用 proper-lockfile，等待 2 秒，10 秒判 stale。
- 加载失败返回 `E_MEMORY_UNAVAILABLE`，不写坏文件。
- 工具卡片与返回值说明“下个新会话或压缩后生效”。

## v1.1 暂缓

完整改动日志 + `/dual-mem undo`、写入策略 `auto` / `confirm` / `off`、跨库搬移动词、手动 `projectKey` 与别名、条目日期显示。

## v1.1 落实（2026-12-13）

上节五项已实现，设计见 `docs/adr/0010-v1-1-changes-policy-move.md`，范围与验收见 `docs/scope-v1.1.md`。

| # | 落实 | 位置 |
|---|---|---|
| 2 / 8 | 追加式 `changes.jsonl`、`/dual-mem log`、`/dual-mem undo` | `src/changes.ts`、`src/undo.ts`、`src/commands/memory.ts` |
| 9 | `writePolicy.global` / `writePolicy.project` 取 `auto` / `confirm` / `off`；`confirm` 用进程内待确认 id | `src/config.ts`、`src/pending.ts`、`src/tools/*.ts` |
| 10 | 新工具 `dual_mem_move`，先写目标后删源，失败回滚目标 | `src/move.ts`、`src/tools/move.ts` |
| 11 | `projectKey` 与 `projectAliases` 覆盖推导键 | `src/project-key.ts`、`src/project-store.ts` |
| 13 | 旁车日期文件与 `/dual-mem show` 的“记录 / 更新” | `src/dates.ts`、`src/store.ts`、`src/commands/memory.ts` |

验收：`npm run verify` 13 files / 90 tests passed。

## v2 必须提供

记忆整理（旧称自动收集）：从对话自动提取候选条目，经待确认队列确认后写入全局库、自身域或共享域；触发时机、用户确认、去重与容量策略在 v2 设计时定，跟踪 issue #8；术语与 `curate.*` 配置键见 `docs/scope-v2.md`。
