---
type: source
title: "Observation: pi-dual-mem 旧待确认草稿成僵尸记录"
tags:
  - pi-dual-mem
  - provisional
  - dream
  - bug
status: observation
created: 2026-12-18
updated: 2026-12-18
slug: obs-2026-12-18-pi-dual-mem-旧待确认草稿成僵尸记录
relevance: medium
observed_at: 2026-12-18T03:45:08.715Z
source_context: 排查并清理 pi-dual-mem 待确认记录报错
---

# 🔍 Observation: pi-dual-mem 旧待确认草稿成僵尸记录

pi-dual-mem 的 provisional 待确认记录（dream 生成，落盘在 <dataDir>/provisional/<project>/active/*.json）在加载时（src/index.ts:513-563）不再按当前校验规则过滤，确认时才在 src/entry-store.ts:149 检查。规则收紧后，旧候选会变成“确认必失败、丢弃不生效、还占 maxPending 名额”的僵尸记录。本次清理了 2026-12-17 09:59–10:19Z 旧代码生成的 5 条（4 条在 pi-dual-mem，1 条在 kf-erp-pdb），归档到各项目 provisional/archive/。用户决定不改程序、只清记录；遗留风险是未来校验规则再变会再次出现同类僵尸草稿，可选的最小防护是确认失败时自动拒绝或加载时复用创建时校验函数过滤，不涉及旧格式兼容。

*Relevance: medium*
*Context: 排查并清理 pi-dual-mem 待确认记录报错*
*Tags: pi-dual-mem provisional dream bug*

---
*Observed: 2026-12-18T03:45:08.715Z*
