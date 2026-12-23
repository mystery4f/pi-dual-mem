# Handoff — pi-dual-mem profile library as one user-persona document

Written: 2026-12-23 (+0800)
Branch: `feat/profile-document` (rebased onto `origin/main` f653fa1 after phase 4's ADR-0069; original base 67eb630)

## Completed

- Document shape: `src/library-descriptions.ts` adds `PROFILE_DOCUMENT_NAME = "user-persona"`, `PROFILE_DOCUMENT_SECTIONS` (five fixed sections as English source constants: core positioning and focus areas, thinking and working style, communication and expression style, strengths/blind spots and potential friction points, collaboration guide for agents; the dream agent renders headings in the user's language), and `PROFILE_SUMMARY_LINE_LIMIT = 120`. `PROFILE_ADMISSION_RULE` (ADR-0068 eager admission) is unchanged.
- Injection: `src/injection-budget.ts` renders the profile branch as one summary line per section (from a `summary:` line under the heading or the section's first sentence, capped at 120 chars) followed by `full text: dual_mem_read name="user-persona" scope=profile`; `src/injection.ts` consumes that rendering and budget accounting counts it. The section is still omitted when the profile library is empty.
- Dream rules: `buildDreamInstructions` in `src/dream.ts` carries a `## Profile document` block: fixed name, five sections and `summary:` line rule, stated-vs-inferred labelled groups, strictly evidence-based with insufficient-evidence marking, mining `dream_search_captures scope=history` filtered to `kind: user`, rewriting the whole document by exact name via `dream_propose_upsert` scope `profile` and compressing to 4,000 characters, folding other profile entries into the rewrite and staging `dream_propose_delete` for them in the same bundle, and that a profile-only document bundle applies directly.
- Dream apply path: `src/dream-tools.ts` detects a bundle whose operations are all scope `profile` targeting the document name and applies it via `applyBundleImmediately` in `src/bundle-transaction.ts` after content-safety and documented-duplicate validation, never staging it in the review store (`src/bundle-store.ts` save wrapper, `src/dream-proposals.ts` validation adjustment). Report line says `Applied directly (profile document)`.
- Direct writes: `src/tools/upsert.ts` refuses `scope=profile` names other than `user-persona` with the teaching error `E_PROFILE_DOCUMENT_NAME`; a document-name upsert treats `writePolicy.profile: "confirm"` as `auto` and writes directly, while `"off"` still refuses (fail closed). Delete and move out of profile stay allowed.
- Guidance: `MEMORY_GUIDANCE` in `src/injection.ts` states the single profile document, the direct-apply exception, wrong-name refusal, and that delete/move stay allowed.
- Tests: new `test/unit/profile-document.test.ts` (6 tests: summary lines + read hint, wrong name refusal, direct apply under confirm, refusal under off, oversized 4,001-char body refused by the 4,000 limit, dream bundle direct apply without review entry); updated `test/unit/dream.test.ts` (profile document rule block), `test/integration/injection.test.ts`, `test/unit/tool.test.ts`, `test/integration/dream.test.ts`.
- Docs: `docs/adr/0070-profile-as-one-persona-document.md` (English, Background / Decision / Rejected options / Consequences / Acceptance, including the user's stated reason for bypassing review, `这个完全 agent 自由写，我不审核`, and that the dream agent may write too), pointer note in `docs/adr/0063-profile-memory-library.md`, `README.md` and `README.zh-CN.md` profile bullets synced plus ADR range updated to 0070, `skills/pi-dual-mem/SKILL.md` profile lines updated.
- Pending panel: not redesigned. Inspection of `src/ui/pending-panel.ts` shows the detail view wraps body lines inside a scrollable window with `contentLimit` defaulting to `DEFAULT_ENTRY_BODY_CHAR_LIMIT` (4,000), so a full-limit body fits; the persona document itself never enters the panel because it applies directly.

## Verification evidence

- `npm run verify`: exit 0 — 111 test files, 1,101 passed, 1 skipped; lint, english, docs and commands checks passed.
- `npm run check:english`: exit 0 — English check passed over src, skills, scripts.
- `npx biome check --write src test` formatted modified files; verify's biome check passes.
- Branch `feat/profile-document` rebased onto `origin/main` f653fa1 (phase 4 ADR-0069); commits 29c7a9c (feat), f9226e5 (docs/ADR-0070), 90d7cc6 (unit dream test), plus this handoff commit.

## How the first document gets written

- Run `/dual-mem dream-run`: the dream agent mines `kind: user` captures (active and archived), rewrites the profile entry named `user-persona` via `dream_propose_upsert`, and `dream_finish_dream` applies that profile-only bundle directly. Any existing atomic profile entries (today the test-data entry "代码块用粉色等宽字体显示") are folded into the document rewrite and deleted in the same bundle.
- Or directly: `dual_mem_upsert` with `scope=profile`, `name=user-persona`, category `preference`, a one-line description and the five-section body applies directly unless `writePolicy.profile` is `off`.

## What is not done / notes

- No new setting key, env var, command or tool; `src/config.ts` defaults untouched; pending panel layout, review store, dream runtime/coordinator/polling and `src/shared-dream-state.ts` untouched; `test/helpers/fake-pi.ts` and `test/loader.test.ts` untouched.
- No migration script by design: the fold-and-delete dream rule keeps the library at one entry over time.
- The injected profile summary relies on the document carrying a `summary:` line (or first sentence) under each heading; a section whose body starts with a long paragraph gets its first sentence capped at 120 characters.
- The ADR range table line in both READMEs was resolved to 0070 after rebasing over phase 4's 0069 entry.
