---
type: source
title: "Observation: #111 与 #112 已合并推送：worktree 同项目键 + dream 状态 fs.watch"
tags:
  - pi-dual-mem
  - worktree
  - dream-watch
  - plan
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-111-与-112-已合并推送-worktree-同项目键-dream-状态-fs-watch
relevance: medium
observed_at: 2026-12-30T10:04:38.132Z
source_context: "派两个 hc 工人落地 #111/#112 并合并推送"
---

# 🔍 Observation: #111 与 #112 已合并推送：worktree 同项目键 + dream 状态 fs.watch

pi-dual-mem main 合并并推送了 b4a7d1d（#111 resolveProjectIdentity 用 git rev-parse --path-format=absolute --git-common-dir 求主仓根，主 checkout 键不变）和 ee46549（#112 createSharedDreamState 用 fs.watch 盯 dreams/state/，50ms 合并重读，watcher 失败退回退避轮询，测试可注入 watch）。合并后主仓 npm run verify 152 文件 1627 测试通过。主仓 PLAN.md 两条任务已由工人改 [x]；agenttrail-plan skill 升到 v1.2，写法约定加了「worktree 工人要用绝对路径改主仓 PLAN.md」。踩坑：合并后 .worktrees 里的 biome.json 让主仓 lint 报 nested root configuration，删掉 worktree 再 verify 才过。

*Relevance: medium*
*Context: 派两个 hc 工人落地 #111/#112 并合并推送*
*Tags: pi-dual-mem worktree dream-watch plan*

---
*Observed: 2026-12-30T10:04:38.132Z*
