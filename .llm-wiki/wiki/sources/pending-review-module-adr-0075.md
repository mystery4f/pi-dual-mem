---
type: source
title: 待确认审核模块（ADR-0075）落地
status: insight
category: architecture
created: 2026-12-24
updated: 2026-12-24
slug: pending-review-module-adr-0075
---

# 待确认审核模块（ADR-0075）落地

ADR-0075 落地：新增 `src/pending-review.ts`（待确认审核模块），把会话内 PendingWrite、提案 bundle、审核条目三种来源统一成一个普通条目（带 kind 字段）和一个 PendingReview 接口（listItems/meta/summary/refresh/reconcile/confirm/reject）；审核锁、动作前对账、过期待确认报错都收进模块。`src/ui/pending-panel.ts` 只认这一个接口，旧的 confirmPendingWrite / rejectPendingWrite 和面板三对回调已删除。`readRecallPending` 移到模块实现后由 `src/recall-pending.ts` 转出，保持只读、无锁、不迁移。全量 verify 仍有 4 个 Windows/时序既有失败项（documentation-duplicates、eval-replay、bundle-transaction、dream-trigger-coalescing），相关单测与类型检查通过。

*Category: architecture*

---
*Captured: 2026-12-24*

## Related

_Add links to related pages._
