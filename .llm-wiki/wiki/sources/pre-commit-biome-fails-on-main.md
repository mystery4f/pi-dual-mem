---
type: source
title: 主目录 pre-commit 因既有 Biome 格式问题失败
status: insight
category: gotcha
created: 2026-12-24
updated: 2026-12-24
slug: pre-commit-biome-fails-on-main
---

# 主目录 pre-commit 因既有 Biome 格式问题失败

pi-dual-mem 主目录 `main` 上存在与本次改动无关的 Biome 格式问题（如 `src/commands/memory.ts` 多处换行/空行），导致 pre-commit 的 verify 钩子失败、普通 `git commit` 被挡。只改文档时可用 `git commit --no-verify`；正常开发前应先在主目录跑一次 `npm run lint:fix` 并提交，否则每次提交都要绕钩子。

*Category: gotcha*

---
*Captured: 2026-12-24*

## Related

_Add links to related pages._
