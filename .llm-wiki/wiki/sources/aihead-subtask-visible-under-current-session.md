---
type: source
title: aihead 子任务要挂在当前会话下才可见
status: insight
category: workflow
created: 2026-12-25
updated: 2026-12-25
slug: aihead-subtask-visible-under-current-session
---

# aihead 子任务要挂在当前会话下才可见

# aihead 子任务必须挂当前会话，否则 herdr-app 看不见

## 结论
- 派 pi 工人用 `aihead core work ...`，从当前会话直接调用（环境里已有 `HC_TERMINAL_ID`），worker 的 `parent` 是当前会话，herdr-app 的侧栏会把它显示为当前会话的子任务。
- 不要用 `hc run --bg --no-parent` 建一个父终端再 `HC_TERMINAL_ID=... aihead core work`，也不要 `aihead --backend core --no-attach`：前者不继承归属，后者源码里 `no_parent: true`（`core_aihead.py` 的 `ensure_core_aihead`），两者都没有 `herdr.space`/`herdr.tab` 标签，herdr-app 按规则直接忽略。
- 交互式 `aihead` 起的 head 终端（`t1bq`/`t1bw`）如果需要显示，必须人工打标签：`hc label <addr> herdr.space=<space> herdr.tab=<tab>`；`t1b7` 的标签值可从 `hc get t1b7` 读出。

## 证据
- `t1bx`（正常）：`hc get t1bx` 显示 `parent: t1b7`，herdr-app 侧栏可见。
- 错误做法：`t1bw` `parent: None`、labels 只有 `aihead.head` 相关，`where` 为空；`t1bq` 同样没有 herdr 标签。

## 相关
- [[aihead]] / [[herdr-core]]

*Category: workflow*

---
*Captured: 2026-12-25*

## Related

_Add links to related pages._
