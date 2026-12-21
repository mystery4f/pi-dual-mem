---
type: source
title: "Observation: pi-dual-mem dream 状态被两台机器同步互写，过期 active 永不结转"
tags:
  - pi-dual-mem
  - dream
  - syncthing
  - durable
status: observation
created: 2026-12-21
updated: 2026-12-21
slug: obs-2026-12-21-pi-dual-mem-dream-状态被两台机器同步互写-过期-active-永不结转
relevance: high
observed_at: 2026-12-21T12:57:05.294Z
source_context: 分析 pi-dual-mem 状态 widget 的 dream interrupted 行
---

# ⭐ Observation: pi-dual-mem dream 状态被两台机器同步互写，过期 active 永不结转

2026-12-21 分析 pi-dual-mem 状态 widget 时发现：`dream interrupted · records 6/6 · error Dream heartbeat expired` 来自 `~/.pi/agent/dual-mem/dreams/state/github.com__mystery4f__pi-dual-mem.json` 的 `active` 记录（startedAt 20:45:20，stage asking-model，scanned 6/6，heartbeatAt 20:46:20，model magpie/group/free-mini），之后无任何 dream/durable 进程存活；`projectStateProgress`（src/dream-state.ts）只在心跳超过 60s 时把 active 显示成 interrupted，不会把它结转成 last，所以红字会挂到下一次做梦。根因：该状态文件被两台机器同时写——同目录有 3 份 Syncthing 冲突副本（20:46:26/20:46:29/20:47:10），另一台 Windows 机器的同次做梦失败，错误 `Missing confirmed sidecar record doc-5.jsonl at sequence 1`；durable sidecar 目录 dream-durable/<项目>/ 也在同步目录里边写边同步。dual-mem/ 下共 18 个 *.sync-conflict-* 文件。附带：该项目 dream-durable/main.jsonl 已 78 MB 且每次做梦追加。待用户选择处理：widget 加时间/结转、.stignore 排除运行态目录并清冲突副本、状态行去掉 legacy refused。

*Relevance: high*
*Context: 分析 pi-dual-mem 状态 widget 的 dream interrupted 行*
*Tags: pi-dual-mem dream syncthing durable*

---
*Observed: 2026-12-21T12:57:05.294Z*
