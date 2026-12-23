---
type: source
title: "Observation: Persona document rewritten to plain words; style rule added to prompts"
tags:
  - pi-dual-mem
  - profile
  - persona-document
  - prompt
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-persona-document-rewritten-to-plain-words-style-rule-added-t
relevance: medium
observed_at: 2026-12-23T14:17:30.020Z
source_context: Rewriting the pi-dual-mem persona document prompt rules
---

# 🔍 Observation: Persona document rewritten to plain words; style rule added to prompts

pi-dual-mem: user rejected the first user-persona document (3256 chars, formal prose, stated-vs-inferred groups) as useless and wanted plain words with snark allowed. Persona rewritten via dual_mem_upsert to 813 chars, five sections 我是谁/怎么做事/怎么说话/毛病/怎么跟我合作, injection block 206 chars. Prompt side: new PROFILE_DOCUMENT_STYLE_RULE in src/library-descriptions.ts is imported by src/dream.ts and src/injection.ts MEMORY_GUIDANCE; dream profile block now says short headings and ~20-char summary lines, dropped stated-vs-inferred groups and 素材/问题 list; dream.test.ts asserts the rule. ADR-0070 updated. commit 6e1440b, pushed.

*Relevance: medium*
*Context: Rewriting the pi-dual-mem persona document prompt rules*
*Tags: pi-dual-mem profile persona-document prompt*

---
*Observed: 2026-12-23T14:17:30.020Z*
