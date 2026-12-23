---
type: source
title: "Observation: Profile injection renders full persona document (ADR-0071)"
tags:
  - pi-dual-mem
  - profile
  - injection
  - adr-0071
status: observation
created: 2026-12-23
updated: 2026-12-23
slug: obs-2026-12-23-profile-injection-renders-full-persona-document-adr-0071
relevance: high
observed_at: 2026-12-23T15:06:05.427Z
source_context: Profile injection renders full persona document
---

# ⭐ Observation: Profile injection renders full persona document (ADR-0071)

pi-dual-mem: `<dual-mem-profile>` injection now renders the full persona document body every turn instead of per-section `summary:` lines plus a `dual_mem_read` read hint (ADR-0071, supersedes ADR-0070's injection shape). renderProfileSection in src/injection-budget.ts joins trimmed bodies with a blank line, empty body falls back to `- indexDetail`, neutralizeInjectedText kept; extractProfileSectionSummaries/truncateSummary/firstSentence/SECTION_HEADING/SUMMARY_LINE removed; PROFILE_SUMMARY_LINE_LIMIT (120) kept for the document style rule, whose wording now warns that the full document is injected every turn. Commit b0567b1 on main; npm run verify exit 0 (112 files, 1112 passed, 1 skipped).

*Relevance: high*
*Context: Profile injection renders full persona document*
*Tags: pi-dual-mem profile injection adr-0071*

---
*Observed: 2026-12-23T15:06:05.427Z*
