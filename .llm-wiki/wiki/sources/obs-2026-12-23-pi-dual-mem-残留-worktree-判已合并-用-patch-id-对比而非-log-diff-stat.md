---
type: source
title: "Observation: pi-dual-mem 残留 worktree 判已合并：用 patch-id 对比而非 log/diff --stat"
tags:
  - pi-dual-mem
  - git
  - worktree
  - patch-id
  - stale-branch
  - merge-detection
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-dual-mem-残留-worktree-判已合并-用-patch-id-对比而非-log-diff-stat
relevance: medium
observed_at: 2026-12-23T12:49:50.971Z
source_context: 清理 pi-dual-mem 残留 worktree，为 profile 画像准入改造腾出干净基线
---

# 🔍 Observation: pi-dual-mem 残留 worktree 判已合并：用 patch-id 对比而非 log/diff --stat

pi-dual-mem 中两条「准入」分支（fix/unified-admission-gate 06095e1、fix/admission-guidance-split 8c5f731）长期挂在 worktree 里看似未合并，实际内容早已在 main 上（对应 78d2e3e 与 5aab602），用 `git diff <b>^ <b> -- src test | git patch-id --stable` 对比 patch-id 完全一致。判「分支是否已合并」不能只看 `git log origin/main..HEAD` 有提交（rebase 后 sha 变了就显示 ahead 1），也不能看 `git diff origin/main..branch --stat`（基点落后 45+ 提交时会报 158 文件 -17k 行，全是假差异）。正确做法：按 subject 在 main 上找到对应提交，再比 patch-id。两条 worktree 的脏文件只有 .llm-wiki/meta/index.md 与 registry.json（wiki 插件噪音），`git worktree remove --force` 加 `git branch -D` 清掉，远端只有 main。

*Relevance: medium*
*Context: 清理 pi-dual-mem 残留 worktree，为 profile 画像准入改造腾出干净基线*
*Tags: pi-dual-mem git worktree patch-id stale-branch merge-detection*

---
*Observed: 2026-12-23T12:49:50.971Z*
