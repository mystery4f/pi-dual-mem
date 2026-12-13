---
type: source
title: "Observation: pi-dual-mem 两个 bug：undo 跨工作区串号与项目键取 fork"
tags:
  - pi-dual-mem
  - bug
  - fix
  - undo
  - changes.jsonl
  - project-key
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-两个-bug-undo-跨工作区串号与项目键取-fork
relevance: high
observed_at: 2026-12-13T15:17:06.624Z
source_context: pi-dual-mem 诊断与修复：undo 跨工作区串号、项目键 fork 优先
---

# ⭐ Observation: pi-dual-mem 两个 bug：undo 跨工作区串号与项目键取 fork

2026-12-13 诊断出两个真 bug 并修掉，CI 49126362697 双平台通过。Bug 1（新发现）：changes.jsonl 是全 dataDir 一份，记录只有 scope 没有工作区身份，/dual-mem undo 会把别的仓库的项目写入当成自己的——报 No entry contains 并卡住本工作区撤销，内容恰好相同时还能改错库。红测 test/integration/undo-scope.test.ts 复现了第一条（第二个工作区的 undo 选中了第一个工作区的记录）。修法：记录加 storePath / targetStorePath，undo 只认 storePath 等于当前库路径的记录，旧记录无字段照旧参与；commit cfdcfb5，ADR-0010 加修订节。Bug 2（issue #12）：项目键原来只按 remote 名排序，fork 排在 origin 前，同仓库两个克隆分成两个库；改为 origin → 当前分支跟踪的 remote（git rev-parse --abbrev-ref --symbolic-full-name @{upstream}）→ 名字排序；commit 388fb71，三条单测覆盖三种情况。两个提醒：bash 与 read 的输出在本会话被过滤器反复折叠（>4KB），小步读取才可靠；hashline replace 若自行补上结尾大括号，原来那行 `}` 会残留成多余括号，tsc 报 TS1128 Declaration or statement expected。

*Relevance: high*
*Context: pi-dual-mem 诊断与修复：undo 跨工作区串号、项目键 fork 优先*
*Tags: pi-dual-mem bug fix undo changes.jsonl project-key*

---
*Observed: 2026-12-13T15:17:06.624Z*
