---
type: source
title: 冲突标记会让 pi 整个起不来（扩展从主仓库加载）
status: insight
category: gotcha
created: 2026-12-25
updated: 2026-12-25
slug: pi-extension-conflict-markers-block-startup
---

# 冲突标记会让 pi 整个起不来（扩展从主仓库加载）

pi-dual-mem 的本地扩展是从主仓库路径 `/home/shui4/.pi/agent/git/github.com/mystery4f/pi-dual-mem/src/index.ts` 加载的，与 cwd 无关。因此只要主仓库工作树里有未解决的 git 冲突标记（如 src/dream-control.ts 的 `<<<<<<<`），任何 pi 进程都会在启动时报 ParseError 并退出——包括 `aihead core work` 派到其他 worktree 的 worker。

现象：`hc` 报 `Error: Failed to load extension ... ParseError: Unexpected token /home/shui4/.pi/agent/git/github.com/mystery4f/pi-dual-mem/src/dream-control.ts:202:0`，worker 立刻 exit 1。

做法：不要在带冲突的主仓库里直接 `git merge` 后派 worker 解冲突；先在主仓库 `git merge --abort` 保持干净，再新建一个 worktree、在该 worktree 里执行合并并由 worker 解冲突，最后主仓库 `git merge --ff-only` 合入。应急可用 `pi -ne` 跳过扩展加载。

*Category: gotcha*

---
*Captured: 2026-12-25*

## Related

_Add links to related pages._
