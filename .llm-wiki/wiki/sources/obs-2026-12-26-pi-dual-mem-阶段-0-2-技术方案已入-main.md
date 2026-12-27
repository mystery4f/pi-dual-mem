---
type: source
title: "Observation: pi-dual-mem 阶段 0-2 技术方案已入 main"
tags:
  - pi-dual-mem
  - architecture
  - tech-plan
  - sqlite
  - syncthing
status: observation
created: 2026-12-26
updated: 2026-12-26
slug: obs-2026-12-26-pi-dual-mem-阶段-0-2-技术方案已入-main
relevance: high
observed_at: 2026-12-26T11:53:02.373Z
source_context: "pi-dual-mem architect: phase 0-2 technical plan"
---

# ⭐ Observation: pi-dual-mem 阶段 0-2 技术方案已入 main

Wrote docs/tech-plan-phase-0-2.md (commit a1a706e on main) for pi-dual-mem phase 0-2: T0-1 profile writePolicy.confirm must become real pending confirmation (src/tools/upsert.ts:258 coercion); T0-2 shared src/store/sync-conflict.ts merging Syncthing conflict copies with conflict state derived at read time (no ledger file); T0-3 dream.sessionEnd default off + shouldCallModel preflight + dream.dailyCallLimit + /dual-mem dream-stats + session-end poll backoff; T0-4 Windows CI #94 + CI runs npm run verify; T1-1 InjectionReport visible in status/doctor with hard char cap and guidance moved first and trimmed <=2000; T1-2 pending expires after 7 days derived from createdAt; Phase 2 SQLite FTS5 index built with node:sqlite into local cache dir (XDG_CACHE_HOME / LOCALAPPDATA), never inside dataDir, rebuilt on mismatch, incremental sync via files(path,mtime,size,hash), SearchIndex seam in src/search-index.ts and src/local-index.ts with lexical fallback. ADR numbers allotted 0105-0110. Could not dispatch to 开发主管 (assistant handoff not permitted for this space).

*Relevance: high*
*Context: pi-dual-mem architect: phase 0-2 technical plan*
*Tags: pi-dual-mem architecture tech-plan sqlite syncthing*

---
*Observed: 2026-12-26T11:53:02.373Z*
