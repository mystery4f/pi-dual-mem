---
type: source
title: 仓库内 .llm-wiki 是跟踪内容，不是噪声，要随任务提交
status: insight
category: workflow
created: 2026-12-25
updated: 2026-12-25
slug: llm-wiki-in-repo-is-committed-content
---

# 仓库内 .llm-wiki 是跟踪内容，不是噪声，要随任务提交

pi-dual-mem 仓库里的 `.llm-wiki/` 是被 git 跟踪、也没被 ignore 的内容：`git log -- .llm-wiki` 里有一串 `docs(wiki): record …` 提交，`git check-ignore` 对它返回未忽略。插件自动改动的 `.llm-wiki/meta/*` 和新建的 `.llm-wiki/wiki/sources/*.md` 属于仓库内容，应当和任务改动一起提交。

本次三批改造期间把 `.llm-wiki` 的改动当成「工人跑出来的噪声」排除了，主仓库一直带着未提交的 wiki 变更；用户提醒后才补提交（`docs(wiki): record dream three-batch review round`）。判断是否提交以 `git ls-files .llm-wiki` 和已有历史为准，不按「看起来像生成物」猜。

*Category: workflow*

---
*Captured: 2026-12-25*

## Related

_Add links to related pages._
