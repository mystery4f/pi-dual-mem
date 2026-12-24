---
type: source
title: "Observation: Syncthing 冲突副本被当成坏审核文件，列目录要过滤"
tags:
  - pi-dual-mem
  - syncthing
  - sync-conflict
  - review-store
  - gotcha
status: observation
created: 2026-12-24
updated: 2026-12-24
slug: obs-2026-12-24-syncthing-冲突副本被当成坏审核文件-列目录要过滤
relevance: medium
observed_at: 2026-12-24T12:12:33.646Z
source_context: 修 pending 面板满屏「Unreadable review item file(s)」红字
---

# 🔍 Observation: Syncthing 冲突副本被当成坏审核文件，列目录要过滤

pi-dual-mem 的数据目录由 Syncthing 多机同步，两台机器同时写同一个审核文件时各留一份 `<name>.sync-conflict-<日期>-<机器>.json` 副本。ReviewStore.readCanonicalDir 之前把副本当真文件读，文件名和内嵌 id 对不上，全部报「Unreadable review item file(s)」，pending 面板打开就是满屏红路径。修复提交 eed54d9：review-store、bundle-store、entry-store 三处列目录统一用 host-file.ts 的 isSyncConflictName 跳过（dream-activity 原本已这么做）。usage.json 和 dreams/activity 走 listHostScopedFiles，本来就跳过冲突副本。这类副本出现在哪个目录取决于该目录是否被 Syncthing 共享；新增列目录代码时，先看目录是否在同步范围内，再决定要不要加 isSyncConflictName 过滤。

*Relevance: medium*
*Context: 修 pending 面板满屏「Unreadable review item file(s)」红字*
*Tags: pi-dual-mem syncthing sync-conflict review-store gotcha*

---
*Observed: 2026-12-24T12:12:33.646Z*
