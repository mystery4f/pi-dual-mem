# Dream program handoff (2026-12-29)

- Scope: issues #101-#109 (fixes, slimming, batching, light mode, nightly catch-up, light run-header scope, cost accounting and mode-aware stats/view).
- Main commit range for the seven-ticket batch: `1cd0b1f..a4a70de`, all pushed to `origin/main` and every ticket closed with a review record.
- Working tree note: unrelated `.llm-wiki/wiki/sources/index.md` and `package-lock.json` were left uncommitted and untouched.
- Verification environment: Windows; known 30s parallel timing flakes in `test/integration/dream-trigger-coalescing.test.ts` (and on earlier runs coordinator/shared-state). Standalone runs pass in ~5s.

## Closed tickets and commits

- #101 `3ee5a00` plus `cb49ade`: `/dual-mem dream-reset` no longer refuses when another session holds the coordinator lease; reset works when no run is active, uses a dedicated dream lock, and reports competing lock holders clearly. Independent reviewer approved; issue closed.
- #102 draft planning ticket was deleted at the user's request; the plan lives in the untracked `.tmp/plan-dream-optimization.md` file (not committed).
- #103 `a142ce3` (`6897e54`, `c7a01e5`, `a142ce3`): slim dream instructions from ~21K chars to 11,950 chars with on-demand `dream_read_guide` (profile/work-mode topics), restored always-on `PROFILE_ADMISSION_RULE`, ADR-0117. Review fixes: guide topic schema validation and admission rule preservation. Merged ff, issue closed.
- #104 `4b6cad0`: slim dream tool descriptions/parameter schemas to 7,886/8,000 chars (`4b6cad0`), 21 tools with semantic schema diff 0. Approved with non-blocking notes; merged ff, issue closed.
- #105 `1cd0b1f`: batch `queries: string[]` on `dream_search_docs`/`dream_search_memories`, labelled per-query output, lock reminder to call `dream_finish_dream` in hard prompt; ADR-0118; desc+schema 7,963/8,000. Approved; merged ff, issue closed.
- #106 `09c7f99` (`1ed49b7`, `bcd3ad1`, `09c7f99`): `DreamRunMode = "full" | "light"` pipeline through triggers/dispatch/runtime/prompt/handoff/journal/checkpoint/report/retry; light session-end mode (8-turn cap, incremental scan mode, trimmed tool catalog, window-only capture search, separate budget/conversation/checkpoint); `/dual-mem dream-session-end [focus]` starts light; nightly remains full; `dream-retry` keeps failed mode; `dream-reset` resets both modes; ADR-0119. Review: r1 CHANGES_REQUESTED (light exposed history scan/pending cleanup; dispatch ignored stored retry mode) -> `bcd3ad1`; r2 APPROVED with guide/ADR nits -> `09c7f99`; r3 APPROVED. Merged ff, issue closed. Non-blocking N3 deferred: light `dream_read_capture` still accepts an old history capture id if passed explicitly (catalog only exposes window capture ids); optional hardening.
- #107 `1fce60d`: `computeDeterministicFindings`/`renderDreamFindings` mode-aware; light computes/renders only near duplicates and keeps scan-window boundary, skipping whole-library duplicates/never-used/stale/over-budget; full unchanged; tests both modes. Reviewer APPROVED, 0 blocking. Merged ff, issue closed. Non-blocking test gaps noted (light report-file assertion; zero-near-duplicate heading omission).
- #108 `bbafa4b` (`d494415`, `a51d3cb`, `bbafa4b`): added `/dual-mem dream-nightly [focus]` heavy command, removed `/dual-mem dream-run` with no alias, persisted `missedCatchUp` marker with one-shot catch-up on next scheduling tick/session start respecting budget/lock/overlap/skip gates and save-before-enqueue, updated docs/help/stale-command check; ADR-0120 supersedes ADR-0029 missed-slot behavior and ADR-0119 command-surface part. Review r1 CHANGES_REQUESTED (B1 stale persistence docs omitted marker and contradicted catch-up); `a51d3cb` fixed B1/N1-N3; r2 APPROVED with R1-R3; `bbafa4b` fixed R1-R3; r3 APPROVED. Merged ff, issue closed.
- #109 `a4a70de` (`4391f23`, `a4a70de`): persisted `DreamRunCost` (`modelCalls`, `toolCalls`, `promptChars`, `estimatedTokens`) on every run-record write path, durable execution counts entries and accumulates across retries and failure/timeout paths, prompt cost measured before context-fit assertion; `dream-stats` shows per-mode recent stats separately with legacy top-level label `executor starts`; `dream-view [full|light]` selects mode and defaults latest, scan-failure fallback preserves partial data; ADR-0121. Review r1 CHANGES_REQUESTED (cost lost on failed/timed-out wait; missing ADR) -> `a4a70de`; r2 APPROVED. Merged ff, issue closed.

## Current command surface

- `/dual-mem dream-session-end [focus]` — light incremental intake (default light mode, 8-turn cap, separate light state).
- `/dual-mem dream-nightly [focus]` — heavy full-library nightly/manual run; `dream-run` is removed.
- `/dual-mem dream-stats` — per-mode recent round stats plus legacy aggregate (executor starts).
- `/dual-mem dream-view [full|light]` — mode-aware view; omission defaults to latest active mode.
- `/dual-mem dream-reset` — resets both mode runtimes and works while another session holds the coordinator lease when no run is active.
- `dream-retry` follows the recorded failed run mode.

## Verification evidence

- #103+#106 line verification green on final trees: #106 `npm run verify` exit 0 (150 files, 1581 passed, 10 skipped); #103 149 files, 1561 passed, 10 skipped after retries; #105 149 files, 1564 passed, 10 skipped; #107 150 files, 1584 passed, 10 skipped; #108 150 files, 1590 passed, 10 skipped.
- #109 final: static checks `check`, `lint`, `check:english`, `check:docs` (121 ADR files unique, bilingual heading counts), `check:commands` all exit 0. Full test suite passed with `npm run test -- --maxWorkers=4` (150 files, 1597 passed, 10 skipped); plain parallel `npm run verify` hit the known `dream-trigger-coalescing` 30s timeout flake, while standalone runs pass (~5.2s).
- Each merged ticket had an independent read-only review; blocking findings were fixed and re-reviewed before merge. Review records live in the corresponding GitHub issue comments; full review files were kept in temporary worktree `.tmp` directories, which were removed on cleanup.

## Docs and ADRs added or updated

- ADR-0117 (slim instructions with guides), ADR-0118 (batch dream search), ADR-0119 (light session-end mode), ADR-0120 (nightly missed catch-up; supersedes ADR-0029 missed-slot behavior and ADR-0119 command-surface part), ADR-0121 (dream cost and mode-aware view).
- Updated EN/ZH usage docs, persistence architecture docs, READMEs, GLOSSARY, `skills/pi-dual-mem/SKILL.md`, stale-command checks.

## Remaining follow-ups

- #106 N3 optional hardening: restrict light-mode `dream_read_capture` to window capture ids when a raw history id is supplied.
- #107 minor test coverage gaps: light report-file omission assertion and zero-near-duplicate heading omission.
- #105 optional polish: query vs queries precedence docs, duplicate query dedupe, empty-input error wording mentions only singular query, stale ADR range wording in `docs/agent-entry.md` (pre-existing).
- #108 round-3 non-blocking nits: `skills/pi-dual-mem/SKILL.md:76` wording still says "next session start" vs line 54 "next scheduling tick or session start"; ADR-0120 line 6 "rest of ADR-0029 stays in force" is broad because ADR-0029 mentions removed manual `dream-run` (optional wording cleanup).
- Open GitHub issues outside this range remain: #94 Windows documentation-duplicates/eval-replay tests on main, #95 review Syncthing conflict auto-merge, #76 permanent notes archive deferred.
