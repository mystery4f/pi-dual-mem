---
type: source
title: "Observation: undo 对 move 记录跨工作区：目标库路径与逐条尝试"
tags:
  - pi-dual-mem
  - undo
  - move
  - storePath
  - bug
  - fix
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-undo-对-move-记录跨工作区-目标库路径与逐条尝试
relevance: high
observed_at: 2026-12-13T16:35:32.623Z
source_context: pi-dual-mem：undo 对 move 记录的跨工作区残留
---

# ⭐ Observation: undo 对 move 记录跨工作区：目标库路径与逐条尝试

2026-12-14 修掉 undo 跨工作区问题在 move 上的残留（提交 dfe1736，CI 双平台 success，108 用例）。现象：仓库 A 把全局条目 `dual_mem_move` 搬进项目库后，记录 `scope: "global"`、`storePath` 是全局库，任何仓库都当成自己的；在没做过事的仓库 B 跑 `/dual-mem undo` 会报 `No entry contains "shared global fact". The source file is unchanged.`（数据不动，只是误报并卡住）。改法两处：`belongsToThisWorkspace` 在记录带 targetScope/targetStorePath 时也要求目标库路径相符；撤销改为从新到旧逐条尝试，遇 `E_NO_MATCH` 继续，全落空才回 `No change is available to undo in this workspace`，其他错误直接报。顺带补上原本缺失的「撤销 move」两个用例（自己搬的能撤、别人搬的不认）。教训：这类「记录归属」bug 修一处要连带检查每条写入路径（upsert/delete/move 三种记录），只测 upsert 会漏掉 move。

*Relevance: high*
*Context: pi-dual-mem：undo 对 move 记录的跨工作区残留*
*Tags: pi-dual-mem undo move storePath bug fix*

---
*Observed: 2026-12-13T16:35:32.623Z*
