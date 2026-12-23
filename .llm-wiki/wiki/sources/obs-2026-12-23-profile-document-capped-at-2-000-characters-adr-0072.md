---
type: source
title: "Observation: Profile document capped at 2,000 characters (ADR-0072)"
tags:
  - pi-dual-mem
  - profile
  - limit
  - adr-0072
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-profile-document-capped-at-2-000-characters-adr-0072
relevance: high
observed_at: 2026-12-23T15:23:43.393Z
source_context: Profile document capped at 2,000 characters
---

# ⭐ Observation: Profile document capped at 2,000 characters (ADR-0072)

pi-dual-mem: the profile persona document has its own fixed body cap of 2,000 characters (PROFILE_DOCUMENT_CHAR_LIMIT in src/entry-file.ts, not a config key), superseding the shared 4,000 entry body limit for profile writes (ADR-0072). Effective profile limit = Math.min(entryBodyCharLimit, 2000): DomainStores.profileStore() builds the profile EntryStore with the min limit (covers direct upsert, move into profile, dream/curate apply via validateUpsertInput), and validateDreamOutput in src/dream.ts applies the profile limit to profile-scope operations only. Prompt text in src/injection.ts, PROFILE_DOCUMENT_STYLE_RULE (src/library-descriptions.ts), dream prompt, dual_mem_upsert scope description, SKILL.md, README all name 2,000; upsert content schema maxLength stays 4000. curate.ts heuristic proposals only target global|domain so unchanged. Commits f1a137c + 6c193c8 (added missing guidance assertion in test/integration/injection.test.ts) on main; npm run verify exit 0 (112 files, 1116 passed, 1 skipped).

*Relevance: high*
*Context: Profile document capped at 2,000 characters*
*Tags: pi-dual-mem profile limit adr-0072*

---
*Observed: 2026-12-23T15:23:43.393Z*
