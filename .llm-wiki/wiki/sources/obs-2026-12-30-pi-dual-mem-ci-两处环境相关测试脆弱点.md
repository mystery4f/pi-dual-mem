---
type: source
title: "Observation: pi-dual-mem CI 两处环境相关测试脆弱点"
tags:
  - pi-dual-mem
  - ci
  - windows
  - flaky
  - test
  - viewport
  - timeout
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-pi-dual-mem-ci-两处环境相关测试脆弱点
relevance: medium
observed_at: 2026-12-30T15:24:28.307Z
source_context: 修复 pi-dual-mem main CI 红
---

# 🔍 Observation: pi-dual-mem CI 两处环境相关测试脆弱点

两处测试在特定环境稳定失败或偶发：1) test/integration/dream-view.test.ts 详情页 TranscriptView 视口默认 16 行；Windows 的临时路径过长会让头部 Directory 行折行，把 "Quoted data from <run-header>" 挤出视口，直接断言失败。修复：测试先按 G 滚到底再断言，路径断言去掉空白与边框字符；Linux 可用 TMPDIR=/tmp/<36字符> 复现。2) test/unit/recall.test.ts 的 buildRecall 内置 RECALL_TIMEOUT_MS=500，CI 慢盘下 578ms 返回 undefined 造成偶发失败；所有正常用例传 timeoutMs: 30_000（test seam），超时用例保留 5000ms。修复提交 f3c19a6，CI 两平台绿。

*Relevance: medium*
*Context: 修复 pi-dual-mem main CI 红*
*Tags: pi-dual-mem ci windows flaky test viewport timeout*

---
*Observed: 2026-12-30T15:24:28.307Z*
