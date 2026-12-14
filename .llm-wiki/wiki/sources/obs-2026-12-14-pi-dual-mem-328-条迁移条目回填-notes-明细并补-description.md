---
type: source
title: "Observation: pi-dual-mem 328 条迁移条目回填 notes 明细并补 description"
tags:
  - pi-dual-mem
  - migration
  - notes
  - inline
  - description
  - defaultDescription
status: observation
created: 2026-12-14
updated: 2026-12-14
slug: obs-2026-12-14-pi-dual-mem-328-条迁移条目回填-notes-明细并补-description
relevance: high
observed_at: 2026-12-14T11:50:18.871Z
source_context: 统计并修复 pi-dual-mem 迁移后 body 指向 notes/ 的条目
---

# ⭐ Observation: pi-dual-mem 328 条迁移条目回填 notes 明细并补 description

pi-dual-mem 迁移缺陷修复（2026-12-14）：v2→v3 迁移把 MEMORY.md 短行写进条目 body，notes/ 明细整体移入 dual-mem-bak，导致 body 里只留「见 notes/<file>.md」死链。精确统计：self 域 405 条中 328 条 body 指向 notes/（328 个 bak notes，全部可解析，0 悬空），另 85 条把指针截断进 name 字段。修复：从 .tmp 备份读原始一句话事实作 description（<=200），body 追加 note 正文（去掉 H1），清理 name 里的指针，共 328 条回填、328 条补 description、85 条清 name。验证：0 条再含 notes/，405 条全部 frontmatter 可解析、type 合法、body 非空，index 行最长达 454 字符未膨胀。关键坑：无 description 的条目注入时 defaultDescription 取 body 首个句子分隔之后的整段且不截断，只回填 body 会让索引行吞掉整篇正文——必须同时写 description。备份 .tmp/dual-mem-self-before-inline-20261214-194928。

*Relevance: high*
*Context: 统计并修复 pi-dual-mem 迁移后 body 指向 notes/ 的条目*
*Tags: pi-dual-mem migration notes inline description defaultDescription*

---
*Observed: 2026-12-14T11:50:18.871Z*
