---
type: source
title: 子代理 resume 报 Freepi 账号不匹配
status: insight
category: gotcha
created: 2026-12-30
updated: 2026-12-30
slug: subagent-resume-freepi-account-mismatch
---

# 子代理 resume 报 Freepi 账号不匹配

恢复一个之前由 magpie/group/deepseek-flash-ha（Freepi 账号）起过的子代理会话时，供应商直接拒绝：`This conversation belongs to another Freepi account. Sharing or rotating accounts isn't allowed; use one account per person.`，run 秒死，worktree 一行没动。

处理：不要反复 resume；在同一个 worktree 重新派一个 delegate worker，把任务上下文、验收标准重写进新任务即可。已确认：resume e8f5ce55 失败（run bcb0931b）后，新派 4d2f4cf5（deepseek-v4.1-flash）顺利完成并合入 main。[[sources/obs-2026-12-30-dream-view-查看器新增-n-p-跳转提示词并合入-main]]

*Category: gotcha*

---
*Captured: 2026-12-30*

## Related

_Add links to related pages._
