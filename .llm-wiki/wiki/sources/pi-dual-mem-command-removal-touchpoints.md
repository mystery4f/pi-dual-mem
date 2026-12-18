---
type: source
title: pi-dual-mem 移除 CLI 子命令的连带触点
status: insight
category: gotcha
created: 2026-12-18
updated: 2026-12-18
slug: pi-dual-mem-command-removal-touchpoints
---

# pi-dual-mem 移除 CLI 子命令的连带触点

pi-dual-mem 删除 CLI 子命令不只是删 `src/commands/memory.ts` 的分支/帮助/补全；用户可见提示和引导也会引用旧命令：

- `src/curate.ts`、`src/dream.ts`、`src/injection.ts` 以及 `src/tools/{upsert,delete,move}.ts` 的待确认提示会告诉用户或模型执行 `/dual-mem confirm <id>`；
- `skills/pi-dual-mem/SKILL.md`、`docs/persistence-architecture*.md`、`GLOSSARY.md`、`docs/eval-curation.md` 和 `eval/curation/replay.json` 都有旧命令字样；
- 回放夹具里的 `"type": "command", "args": "confirm pending-1"` 会让 `test/integration/curation-replay.test.ts` 失败；普通 grep 只看 `runCommand` 容易漏掉。

2026-12-18 删除 confirm/reject 时，手动 grep 才发现并清理了这些面；`npm run verify` 之前也不会捕捉文档/提示里的旧命令文案。保留的内部 `confirmPendingWrite` / `rejectPendingWrite` 仍供 `PendingPanel` 使用。

*Category: gotcha*

---
*Captured: 2026-12-18*

## Related

_Add links to related pages._
