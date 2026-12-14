---
type: source
title: pre-commit 钩子验工作树而非索引，拆提交必撞未跟踪拒绝
status: insight
category: devops
created: 2026-12-14
updated: 2026-12-14
superseded: 2026-12-14
slug: pre-commit-cannot-verify-split-commits
---

# pre-commit 钩子验工作树而非索引，拆提交必撞未跟踪拒绝

> **已修正（2026-12-14，beb1f02）**：钩子已改成验索引——`git write-tree` + `git commit-tree` 出一个快照提交，在 `mktemp -d` 的 worktree 里软链 `node_modules` 后跑 `npm run verify`，未跟踪文件的检查随之删除。`git commit` 传给钩子的 `GIT_INDEX_FILE=.git/index` 必须在钩子开头 `unset`，否则嵌套 worktree 会报 `.git/index：打开索引文件失败: 不是目录`。下面记的是修正前的行为，留作背景。

## 场景

把一次改动拆成多个提交（hunk 级拆分）时，`.githooks/pre-commit` 会拒绝提交。

## 机制（`.githooks/pre-commit`）

- 钩子对**工作树**跑 `npm run verify`（不是索引），所以索引里只有一半改动时，它验的仍是完整工作树——永远绿。
- 真正拦住的是第二段：`git ls-files --others --exclude-standard -- src test skills scripts` 非空且索引里有 `src test skills scripts` 的改动 → 直接 exit 1。

## 为什么拆提交必然撞上

拆提交时新文件（如 `src/injection-budget.ts`）只能属于后面的提交；在提交前一个时它就是「未跟踪」。
把新文件临时 `mv` 进 `.tmp/` 也不行：前面的提交引用 `./injection-budget.js`，verify 的 tsc 立刻失败。

## 可用做法

1. 临时挪走新文件 → 只适用于新文件无人引用的情况。
2. `git commit --no-verify`，事后三重补偿：主树跑 `npm run verify`；每个提交 `git worktree add /tmp/wt-<sha> <sha>` + `ln -sfn "$PWD/node_modules" /tmp/wt-<sha>/node_modules` + `npx tsc -p tsconfig.dev.json`，README 里记录每个 sha 的 tsc_exit。

## 改进点

钩子可以改成对**索引**验证：`git write-tree` 后 `git worktree add` 到临时目录再跑 verify，代价约 5 秒，但能真正验「这个提交单独是否成立」，`--no-verify` 也就不再必要。

相关：[[pi-plugin]]

*Category: devops*

---
*Captured: 2026-12-14*

## Related

_Add links to related pages._
