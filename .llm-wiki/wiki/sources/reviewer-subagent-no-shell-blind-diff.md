---
type: source
title: 只读评审子代理缺 shell 时，任务里要给 diff 与验收原文
status: insight
category: devops
created: 2026-12-30
updated: 2026-12-30
slug: reviewer-subagent-no-shell-blind-diff
---

# 只读评审子代理缺 shell 时，任务里要给 diff 与验收原文

本次 pi-dual-mem #114–#116 评审反复踩到：`~/.pi/agent/agents/reviewer.md` 的白名单只有 read/grep/find/ls/watchdog_diff，没有 bash；同时 `~/.pi/agent/bin/rg` 与 `fd` 权限是 644（非可执行），Linux 上 grep/find 工具直接 EACCES。结果评审子代理①打不开 `git diff`，靠对拍 worktree 文件猜；②拿不到 issue 验收原文；③报告的 verify 数字与真实不符（旧日志 1656 而非修复后的 1660），必须主会话自己重跑。

可复用做法：给 reviewer 的任务里写明 base..HEAD 范围之外，还要把验收要点贴进去；要求主会话在合并前重跑 `npm run verify`；环境侧修 `chmod +x ~/.pi/agent/bin/{rg,fd}`（或删掉这两个无用 Linux 副本）并考虑给评审子代理一个只读的 git diff 入口。相关：ADR-0125、commit a8473e0、合并 a916861。

*Category: devops*

---
*Captured: 2026-12-30*

## Related

_Add links to related pages._
