---
type: source
title: Dream duplicate gate blind to user instruction files
status: insight
category: design
created: 2026-12-23
updated: 2026-12-23
slug: dream-duplicate-gate-blind-to-user-instruction-files
---

# Dream duplicate gate blind to user instruction files

Dream's documented-duplicate gate (`src/documentation-duplicates.ts`) scans only project-root README*/AGENTS.md and `docs/**/*.md`. Rules living in user instruction files (`~/.pi/agent/context/**/*.md`, `~/.pi/agent/AGENTS.md`, `~/.pi/AGENTS.md`) are invisible to it, so dream judged "no overlap" while proposing an entry that duplicates `~/.pi/agent/context/always/engineering.md:7` (hc-send requirement already in every prompt via `~/.pi/agent/context/always/engineering.md`).

Fix in flight: issue #93 adds those instruction files to the duplicate gate and makes `dream_search_docs`/`dream_read_doc` read them.

*Category: design*

---
*Captured: 2026-12-23*

## Related

_Add links to related pages._
