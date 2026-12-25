# ADR-0101 — Shared proposal, entry-rule and dream-view modules

## Background

The dream toolbox, CRUD tools and bundle transaction each re-implemented validation order and proposal conflict checks: staging, validation and finishing each called the checklist in their own order, and the "does this proposal duplicate project docs" scan lived in two places. Entry length limits and the profile target name rule were read from three call sites, the project key file path was built inline by three stores, and `src/dream-view.ts` mixed parsing/projection with rendering. The progress text rendered by the status widget and the dream view panel duplicated the same count wording, and the run report shape was assembled by hand in several return paths.

## Decision

- Add `src/dream/proposal-checks.ts` exporting `checkProposalGroup(input, service, group, mode)`, the single pipeline for proposal checks: service validation, documented-content duplicate detection (`documentedProposalFailure`, skipping shared-domain upserts), then bundle conflict checks (`findProposalBundleConflict`, `proposalBundleConflictReason`). Staging, validation and finishing all call this pipeline.
- Add `src/entry-rules.ts` exporting `resolveEntryLimits(sources)` (limits resolved from tool argument, config, then default for description and body) and `profileTargetIssue(name, existingProfileNames?)`; the CRUD tools, dream prompt, legacy validation and bundle transaction use the shared rules.
- Extend `src/project-key.ts` with `projectPath(dataDir, segments, encodedProjectKey)` producing the per-project JSON path; the three stores build their paths through it.
- Split `src/dream-view-projection.ts` out of `src/dream-view.ts` with the pure transcript parsing and projection (raw message/entry parsing, progress parsing, view progress mapping, project data and usage extraction), leaving `src/dream-view.ts` as loading and view orchestration.
- Add `src/ui/palette.ts` for shared muted/styled ANSI output and `src/ui/progress-format.ts` exporting `formatProgressCounts` and `progressSummaryParts`, used by the status widget and the dream view panel.
- `buildDreamRunReport(input: Partial<DreamRunReport> & { ok: boolean })` accepts any subset of the report fields and fills defaults, replacing the hand-built report literals in the run paths.

## Rejected options

- **Keep per-call-site checklists and let each validate separately**: ordering drifts silently and a newly added check reaches only some paths.
- **Merge the view projection back into the panel**: rendering and parsing share no dependencies; keeping parsing pure keeps its tests model-free.
- **Keep progress wording in both widgets**: the formats already diverged once; one formatter keeps the status line and the panel consistent.
- **Give the report a class hierarchy**: the report is a plain data shape; partial input plus defaults is enough and matches the JSON serialization.

## Consequences

- Proposal validation order and duplicate-doc refusal are defined once in `src/dream/proposal-checks.ts` and shared by staging, validation and finishing.
- Entry limit and profile-target rules, project file paths and progress wording each have one source.
- `src/dream-view.ts` shrinks to loading; transcript projection tests import `src/dream-view-projection.ts` directly.
- `npm run verify` covers the modules through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
