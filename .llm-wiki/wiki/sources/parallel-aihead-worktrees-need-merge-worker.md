---
type: source
title: 并行 worktree 改同一批文件必冲突，用专用 merge worker 收口
status: insight
category: workflow
created: 2026-12-25
updated: 2026-12-25
slug: parallel-aihead-worktrees-need-merge-worker
---

# 并行 worktree 改同一批文件必冲突，用专用 merge worker 收口

pi-dual-mem 的 dream 多路并行改造里，三个 aihead worker 各占一个 git worktree、各自 verify 通过，但合并时仍会在共享文件上撞冲突：第一批 4 处（dream-control.ts、dream-triggers.ts、shared-dream-state.ts），第二批 3 处（dream-run-recorder.ts、dream-run.ts、dream-view.ts）。这是因为各路同时改同一批 dream 核心文件。

有效做法：不要在 main 上直接合并；单独建一个 merge worktree，派一个专门的 merge worker 顺序合并各路、逐冲突保留两边意图、在 worktree 里跑 `npm run verify`，主仓库再 ff-only 合入。派单时把「两边意图都要保留，不丢任何一边」和对未合的另一路的功能点写清楚，merge worker 才能正确取舍（例如保留 proposals 的 projectKey 校验，同时保留 triggers 的 shuttingDown 守卫）。

*Category: workflow*

---
*Captured: 2026-12-25*

## Related

_Add links to related pages._
