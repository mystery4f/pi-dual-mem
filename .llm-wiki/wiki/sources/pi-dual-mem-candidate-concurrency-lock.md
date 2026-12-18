---
type: source
title: pi-dual-mem 候选并发锁与 Dream 快照跳过
status: insight
category: architecture
created: 2026-12-18
updated: 2026-12-18
slug: pi-dual-mem-candidate-concurrency-lock
---

# pi-dual-mem 候选并发锁与 Dream 快照跳过

pi-dual-mem 的待确认候选（provisional candidate）在多个宿主会话之间按候选文件串行化：`ProvisionalStore.withCandidateLock` 使用 `active/<id>.json.lock`（token/pid/时间戳，30 秒无更新视为陈旧，最长等待 5 秒）。`withPendingCandidate` 在锁内读取候选并执行记忆写入，成功后仍在锁内归档；`markRefused` 只把仍是 pending 的候选标为 refused，缺失或已被处理时返回 undefined。并发 confirm/reject 只有一个成功，失败方通过 `PendingWriteStaleError` 得到 stale。

`runDream` 在拿到项目 dream 锁后立即快照活跃候选签名；保存阶段如果某候选原本活跃但期间已消失，就跳过并记 skipped，避免重建已确认候选；如果 `save` 返回 refused，计 `refused-collision` 且不入队。回归测试在 `test/integration/dream-concurrency.test.ts` 与 `test/unit/provisional-store.test.ts`。相关：[ADR-0028](/docs/adr/0028-sleep-style-capture-scan.md)、[ADR-0033](/docs/adr/0033-multi-session-pending.md)。

*Category: architecture*

---
*Captured: 2026-12-18*

## Related

_Add links to related pages._
