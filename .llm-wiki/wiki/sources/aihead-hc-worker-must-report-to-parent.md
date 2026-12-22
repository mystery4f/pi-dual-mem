---
type: source
title: aihead hc worker must be told to hc send parent
status: insight
category: gotcha
created: 2026-12-22
updated: 2026-12-22
slug: aihead-hc-worker-must-report-to-parent
---

# aihead hc worker must be told to hc send parent

When dispatching an `hc run` worker with `pi`, the worker only replies in its own pane unless the task/brief explicitly tells it to report to the parent terminal, e.g. `hc send t134 "<short report>"`.

- Evidence: t148's brief omitted the report line and it finished without notifying parent; t149 used the same setup plus an explicit `hc send t134` line and its report arrived as `<hc from="t149">WORKER_REPLY_OK: 2+2=4</hc>`.
- Also state clearly that the launched session is the implementation worker and must do the work directly — global preference "实现类任务用 aihead 派后台 worker" can otherwise make it think it should spawn another worker (t148 quote in m02496).
- Verification: explicit report instruction is sufficient; no code change was needed for the channel.

*Category: gotcha*

---
*Captured: 2026-12-22*

## Related

_Add links to related pages._
