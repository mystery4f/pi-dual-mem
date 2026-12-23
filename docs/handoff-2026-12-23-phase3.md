# Handoff — pi-dual-mem phase 3: smaller entry point

Written: 2026-12-23 (+0800)
Branch: `refactor/phase3-smaller-entry-point` (from `origin/main` 9b0c35e)

## Completed

- Step 3.1 (`dbf8d50`): moved the pure status helpers (`configSnapshot`, `buildStatus`, `formatCaptureDetail`, `styleUsage`, `styleCount`, `stylePending`, `renderDomainBadges`, `DOMAIN_BADGE_COLORS`) unchanged into `src/status.ts` (156 lines).
- Step 3.2 (`f939fc7`): extracted the shared dream-state cache, settle/enqueue helpers, write queue and poll into `createSharedDreamState` in `src/shared-dream-state.ts` (267 lines); added the `isLeader` dependency to its deps.
- Step 3.3 (`4fdd27c`): extracted the durable runtime into `src/dream-runtime.ts` (429 lines) and the coordinator/triggers/schedulers/manual dream starter into `src/dream-triggers.ts` (654 lines). Replaced every leader check with one leader gate (`createLeaderGate` with `requireLeader`, `holdsLease`, `assertLeadership`), exporting `DREAM_LEASE_LOST_MESSAGE` and throwing that exact message from one place. Added `test/unit/dream-leader-gate.test.ts`.
- Step 3.4: verified the factory only constructs modules and registers hooks/tools/commands; no action method runs before `session_start`; `test/integration/loader.test.ts` is unchanged and green. Documented in this handoff.

## New file sizes

- `src/status.ts`: 156
- `src/shared-dream-state.ts`: 267
- `src/dream-runtime.ts`: 429
- `src/dream-triggers.ts`: 654
- `src/index.ts`: 1143 (down from 2277; registered names and `ExtensionOptions` unchanged)

## Verification evidence

- `npm run check`: exit 0
- `npm run test:integration`: exit 0 — 33 files, 245 tests passed
- `npm run test:unit`: exit 0 — 76 files, 837 passed, 1 skipped
- `npm run verify`: exit 0 — 109 files, 1082 passed, 1 skipped; lint/english/docs/commands checks passed
- `grep -c "isLeader()" src/index.ts`: `0`
- `git diff --stat origin/main -- test/support/fake-pi.ts test/integration/loader.test.ts`: empty (0 diff lines)
- `node scripts/probe-wire.mjs before pi-dual-mem` under `PI_AGENT_DIR=$PWD/.tmp/agent-probe`: diff against `.tmp/probe-wire-before.txt` exit 0 (same tools, tags and system size; run with the same variant label because the temp cwd path length changes the 6-char size delta)
- New file line counts all below 1000.

## Not done / notes

- No ADR was added: this is a pure refactor following the approved phase plan, with no new decision beyond the existing plan.
- No bilingual docs carry an entry/module inventory matching the new files; nothing synced.
- Review non-blocking items: the five items were not present in the repository, so none were fixed or listed here; pass them in the review response if they still need addressing.
- Phase 3 does not remove the inline hook bodies from `src/index.ts`; it is now 1143 lines and still constructs + registers only, with all action work delayed to `session_start` or later.
