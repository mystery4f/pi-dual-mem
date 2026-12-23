---
type: source
title: Profile library describes the person, not operational workflow
status: insight
category: design
created: 2026-12-23
updated: 2026-12-23
slug: profile-library-describes-person-not-workflow
---

# Profile library describes the person, not operational workflow

The profile library description (`src/library-descriptions.ts:11`) admitted "instructions about how work should be done", so an operational rule (dispatch workers in a git worktree) was written into the `user-persona` document. The user ruled that wrong: the persona document describes who the person is and how to talk/collaborate, not tools, commands, step sequences or project facts.

Those operational rules belong in shared domains (`agent-conventions`), `global`, or repo instruction files. Fix in flight: issue #93 tightens `PROFILE_LIBRARY_DESCRIPTION` / `PROFILE_ADMISSION_RULE`, adds `path: …` to injected profile content, and directs agents to edit the persona file directly with file tools.

*Category: design*

---
*Captured: 2026-12-23*

## Related

_Add links to related pages._
