---
type: source
title: "Observation: Issue #93 merged: instruction-file duplicate gate, profile admission, profile path injection"
tags:
  - pi-dual-mem
  - issue-93
  - profile
  - dream
  - duplicate-gate
  - adr
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-issue-93-merged-instruction-file-duplicate-gate-profile-admi
relevance: medium
observed_at: 2026-12-23T15:57:42.916Z
source_context: "issue #93 implementation and merge"
---

# 🔍 Observation: Issue #93 merged: instruction-file duplicate gate, profile admission, profile path injection

Issue #93 merged to main as commit d0b104f (after ff from feat/profile-rule-instruction-dups).

- documentation-duplicates gate and dream_search_docs/dream_read_doc now cover user instruction files: `<agentDir>/AGENTS.md`, parent AGENTS.md, and `<agentDir>/<extraContext.dir>/**:*.md` (default `context`); skills are not scanned.
- Profile admission narrowed: operational/dispatch rules never go to profile; profile describes the person.
- `<dual-mem-profile>` first content line is `path: profile/entries/user-persona.md` (data-dir relative) so the persona doc is edited with ordinary file tools; snapshot refreshes next turn on mtime/size change.
- PROFILE_DOCUMENT_STYLE_RULE requires assistant first-person voice describing the user ("my user is ...", never "I am ...").
- Added ADR-0073 and ADR-0074; unit tests for instruction-file duplicates and profile document refresh.
- npm run verify exit 0: 113 test files, 1119 passed, 1 skipped. Issue #93 closed; worker t171 killed; worktree and branch removed.

*Relevance: medium*
*Context: issue #93 implementation and merge*
*Tags: pi-dual-mem issue-93 profile dream duplicate-gate adr*

---
*Observed: 2026-12-23T15:57:42.916Z*
