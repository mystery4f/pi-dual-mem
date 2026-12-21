---
type: source
title: "Observation: stignore 排除 dream 运行时状态，清 36 份冲突副本"
tags:
  - syncthing
  - stignore
  - pi-dual-mem
  - dream
  - 冲突副本
status: observation
created: 2026-12-21
updated: 2026-12-21
slug: obs-2026-12-21-stignore-排除-dream-运行时状态-清-36-份冲突副本
relevance: medium
observed_at: 2026-12-21T14:29:47.728Z
source_context: 用户指示修改 ~/.pi/stignore.txt，终止两台机器 dream 状态互写
---

# 🔍 Observation: stignore 排除 dream 运行时状态，清 36 份冲突副本

方案 2（.stignore）已执行：`~/.pi/stignore.txt` 在「会话/运行时状态」段新增 5 行忽略——`(?d)/agent/dual-mem/dream-durable`、`dreams/state`、`dreams/coordinator`、`dreams/rerun`、`dreams/session-end`（本机 `~/.pi/.stignore` 只有一行 `#include stignore.txt`，规则即刻生效，Syncthing 会自动重读 ignore 文件）。删除了 36 份 `*.sync-conflict-*`（dream-durable 7 份、coordinator 9+1 份 .tmp、rerun 8 份、session-end 1 份、state 5 份、captures 1 份 lock）。忽略规则不会删除对端已有文件：Windows 机上的 dream-durable（含 88MB main.jsonl 的旧副本）和 dreams/state 旧文件需在那边手工清一次。dream 报告 .md 仍同步；captures 仍同步（T0 记录是记忆，只删了冲突 lock）。

*Relevance: medium*
*Context: 用户指示修改 ~/.pi/stignore.txt，终止两台机器 dream 状态互写*
*Tags: syncthing stignore pi-dual-mem dream 冲突副本*

---
*Observed: 2026-12-21T14:29:47.728Z*
