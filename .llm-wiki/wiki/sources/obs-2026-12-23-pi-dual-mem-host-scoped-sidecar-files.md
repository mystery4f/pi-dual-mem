---
type: source
title: "Observation: pi-dual-mem host-scoped sidecar files"
tags:
  - pi-dual-mem
  - sync
  - host-scoped-files
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-pi-dual-mem-host-scoped-sidecar-files
relevance: high
observed_at: 2026-12-23T14:35:07.095Z
source_context: Host-scoped sidecar files for pi-dual-mem
---

# ⭐ Observation: pi-dual-mem host-scoped sidecar files

pi-dual-mem cross-machine sidecars now use host-scoped filenames via src/host-file.ts (hostSlug/hostScopedName/hostScopedPath/listHostScopedFiles): changes-<host>.jsonl, usage-<host>.json, provenance-<host>.json, dreams/activity/<encoded>-<host>.json. Writes go only to the local host file; reads merge all host files plus legacy unsuffixed files and skip .sync-conflict-* copies. Usage mutations read-modify-write local only, merged read sums counters; provenance merges newest createdAt per key; change log dedupes by id and sorts by timestamp with stable encounter order (id tiebreak caused same-ms flakiness in bundle-transaction test). Implemented on branch feat/host-scoped-files commit c5530c4, npm run verify green.

*Relevance: high*
*Context: Host-scoped sidecar files for pi-dual-mem*
*Tags: pi-dual-mem sync host-scoped-files*

---
*Observed: 2026-12-23T14:35:07.095Z*
