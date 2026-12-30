---
type: source
title: "Observation: recall 集成测试 ubuntu 偶发失败已修：加 recallTimeoutMs seam"
tags:
  - pi-dual-mem
  - ci
  - flaky
  - recall
  - test
  - timeout
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-recall-集成测试-ubuntu-偶发失败已修-加-recalltimeoutms-seam
relevance: medium
observed_at: 2026-12-30T15:52:36.064Z
source_context: 修复 ubuntu CI 上 integration/recall.test.ts 偶发失败
---

# 🔍 Observation: recall 集成测试 ubuntu 偶发失败已修：加 recallTimeoutMs seam

根因：test/integration/recall.test.ts:187 走 extension context hook，内部 buildRecall 默认 RECALL_TIMEOUT_MS=500，ubuntu 慢机跑到 643ms 超时返回 undefined，handler 返回 undefined，断言报 AssertionError: Target cannot be null or undefined。修法：ExtensionOptions 增加 recallTimeoutMs（src/index.ts:126），context hook 传 timeoutMs: options.recallTimeoutMs（src/index.ts:688），集成测试 setup 传 30_000；docs/plan-refactor-phases{,.zh-CN}.md 的字段计数 13→14。提交 11b7786 推送后 CI run 52784642636 ubuntu + windows 均 success；npm run verify 1678 passed | 1 skipped。

*Relevance: medium*
*Context: 修复 ubuntu CI 上 integration/recall.test.ts 偶发失败*
*Tags: pi-dual-mem ci flaky recall test timeout*

---
*Observed: 2026-12-30T15:52:36.064Z*
