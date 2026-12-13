---
type: source
title: "Observation: pi-dual-mem：单机事实不设归属库、受害扩展不修（用户决定）"
tags:
  - pi-dual-mem
  - decision
  - memory
status: observation
created: 2026-12-13
updated: 2026-12-13
slug: obs-2026-12-13-pi-dual-mem-单机事实不设归属库-受害扩展不修-用户决定
relevance: medium
observed_at: 2026-12-13T14:42:26.263Z
source_context: pi-dual-mem v1.1 收尾后的待定项清零
---

# 🔍 Observation: pi-dual-mem：单机事实不设归属库、受害扩展不修（用户决定）

2026-12-13 用户对「单机事实放哪」回复「不管」：不存，不建 `~/.pi/agent/context/host/` 文件，用到现查。与 ADR-0013 的现有规则一致（只对一台机器或一个时刻成立的事实不进任何库），不需要改代码或文档。同一轮里「冻结提示词的受害扩展」（pi-adr、pi-skillbutler）也维持不修：pi-adr 只认 `docs/decisions` 目录，本机仓库用 `docs/adr`；skillbutler 本机没有 `skillbutler.yml`，覆盖层是空操作。以后不必再向用户提这两件事。

*Relevance: medium*
*Context: pi-dual-mem v1.1 收尾后的待定项清零*
*Tags: pi-dual-mem decision memory*

---
*Observed: 2026-12-13T14:42:26.263Z*
