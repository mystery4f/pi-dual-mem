---
type: source
title: 多会话待确认项设计：共享候选与会话本地项
status: insight
category: architecture
created: 2026-12-18
updated: 2026-12-18
slug: pi-dual-mem-multi-session-pending-design
---

# 多会话待确认项设计：共享候选与会话本地项

ADR-0033 定义多会话待确认项的边界：dream 候选以项目 `<dataDir>/provisional/<projectKey>/active/` 为权威来源，会话里的 `PendingWrites` 中 dream 项只是视图缓存；confirm-policy 工具写入和 heuristic/model curate 是会话本地项，不跨会话、不在会话关闭后保留。

对账是拉取式的：session_start、打开 `/dual-mem pending`、刷新状态栏、执行 confirm/reject 前读取权威池，补齐缺失共享项并移除已归档/拒绝/消失项，保留本地项；读取失败不裁剪现有视图。计数使用合并后的唯一可操作项：共享 pending + 会话本地 pending（按 id 去重），refused 不计入 pending。stale 时移除共享项并刷新，不重新入队。不引入 watcher/RPC；其他会话修改在下一个对账点体现。实现阶段扩展 `test/integration/dream-concurrency.test.ts` 与面板/控件测试。见 `docs/adr/0033-multi-session-pending.md`。

*Category: architecture*

---
*Captured: 2026-12-18*

## Related

_Add links to related pages._
