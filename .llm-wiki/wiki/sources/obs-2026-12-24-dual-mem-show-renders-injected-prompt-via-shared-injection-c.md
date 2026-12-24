---
type: source
title: "Observation: dual-mem show renders injected prompt via shared injection code"
tags:
  - pi-dual-mem
  - show
  - injection
  - prompt
  - snapshot
status: observation
created: 2026-12-24
updated: 2026-12-24
slug: obs-2026-12-24-dual-mem-show-renders-injected-prompt-via-shared-injection-c
relevance: high
observed_at: 2026-12-24T03:43:50.908Z
source_context: pi-dual-mem /dual-mem show injected-prompt rendering
---

# ⭐ Observation: dual-mem show renders injected prompt via shared injection code

`/dual-mem show` now reads the session snapshot via options.snapshots.ensure/getCurrent and renders through the same memorySections + renderSectionsForPrompt path used for injection, so its output is the model-visible prompt text (`<dual-mem-profile>` / `<dual-mem-global>` / `<dual-mem-domains>`). Target filter all|profile|global|self|<domain> splits the rendered domains section. Removed renderReportBody/groupEntryLines/formatEntryLine. Provenance labels now only from dual_mem_read/list_memories; SKILL.md lines 45 and 87 updated. Commit c0ac5f7 on main; 35 command/provenance tests green.

*Relevance: high*
*Context: pi-dual-mem /dual-mem show injected-prompt rendering*
*Tags: pi-dual-mem show injection prompt snapshot*

---
*Observed: 2026-12-24T03:43:50.908Z*
