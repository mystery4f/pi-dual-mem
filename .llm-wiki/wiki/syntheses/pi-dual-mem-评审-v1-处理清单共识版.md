---
type: synthesis
title: pi-dual-mem 评审 v1 处理清单（共识版）
created: 2026-12-12
updated: 2026-12-12
---

# pi-dual-mem 评审 v1 处理清单（共识版）

2026-12-13，开发会话与评审会话逐条讨论后达成共识，老板确认按本清单执行。原始缺陷见仓库 `docs/review-v1.md`；完整落点见 `docs/review-response.md`，具体设计以 `docs/scope-v1.md`、`docs/tools-v1.md` 和 `docs/adr/` 为准。

| # | 最终结论 |
|---|---|
| 1 | 容量拒绝只返回候选，由用户决定删改；模型不得自行删除 |
| 2 | v1 每次写入前保留单份 `.bak`；完整改动日志与 `undo` 排 v1.1 |
| 3 | 加 `/memory refresh` 追加快照；写盘后卡片与返回值提示生效时机 |
| 4 | 条目原样进 section，只中和 section 闭合标签，不全量转义尖括号 |
| 5 | 新增第六类 `decision`，用于阶段决策与决策指针 |
| 6 | 接受八项边界，逐项写进 ADR/验收线 |
| 7 | 不共存；启动检测旧插件并给停用步骤；全局默认上限 8,000；一次性导入可重复 |
| 8 | 同第 2 条：v1 备份，v1.1 完整日志与撤销 |
| 9 | 写入策略 `auto` / `confirm` / `off` 排 v1.1 |
| 10 | 跨库搬移动词推迟到 v1.1；先指导“先存后删”，不自动搬移 |
| 11 | v1 采用 git remote 稳定排序；手动 `projectKey` 与别名排 v1.1 |
| 12 | 旧数据检测与一次性导入纳入 v1，发布会话前完成 |
| 13 | 条目日期显示排 v1.1 |

## 第 5 条：分类定为六个

`preference` / `architecture` / `decision` / `convention` / `gotcha` / `workflow`

`decision` 收阶段决策与“为什么这么做”的决策指针，避免把项目阶段决策塞进 `architecture`，也避免把外部引用类事实贴错标签。

## 写入安全

- 写盘前保留单份 `MEMORY.md.bak`；备份失败不写。
- `.lock` 用 proper-lockfile，等待 2 秒，10 秒判 stale。
- 加载失败返回 `E_MEMORY_UNAVAILABLE`，不写坏文件。
- 卡片与返回值说明“下个新会话或压缩后生效”。

## v1.1 暂缓

完整改动日志 + `/memory undo`、写入策略 `auto` / `confirm` / `off`、跨库搬移动词、手动 `projectKey` 与别名、条目日期显示。

## v2 必须提供

自动收集：从对话自动提取候选记忆；触发时机、用户确认、去重与容量策略在 v2 设计时定，跟踪 issue #8。

## 来源

- `docs/review-v1.md`（原始评审）
- `docs/review-response.md`（共识清单）
- `docs/scope-v1.md`、`docs/tools-v1.md`、`docs/adr/0009-write-safety.md`
- `.pi-plugin-chain-state.md`（Phase 1 状态）
