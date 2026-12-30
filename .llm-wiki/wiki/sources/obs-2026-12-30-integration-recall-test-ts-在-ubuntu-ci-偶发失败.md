---
type: source
title: "Observation: integration/recall.test.ts 在 ubuntu CI 偶发失败"
tags:
  - pi-dual-mem
  - ci
  - flaky
  - test
status: observation
created: 2026-12-30
updated: 2026-12-30
slug: obs-2026-12-30-integration-recall-test-ts-在-ubuntu-ci-偶发失败
relevance: medium
observed_at: 2026-12-30T15:35:21.617Z
source_context: retro after merging dream-view prompt jump
---

# 🔍 Observation: integration/recall.test.ts 在 ubuntu CI 偶发失败

Merge push 58fee14 的 CI run 52781072395 中 ubuntu-latest 失败：test/integration/recall.test.ts > recall hooks > "adds a hidden recall custom message after input when enabled" 报 AssertionError: Target cannot be null or undefined.；windows-latest 通过。下一个 commit 5a64e87（同代码+wiki 文件）的 run 52781281722 两平台全绿，确认是偶发 flake 而非代码回归。与已有 obs「pi-dual-mem CI 两处环境相关测试脆弱点」同类，新的点在 integration/recall.test.ts 的 recall hooks 用例。

*Relevance: medium*
*Context: retro after merging dream-view prompt jump*
*Tags: pi-dual-mem ci flaky test*

---
*Observed: 2026-12-30T15:35:21.617Z*
