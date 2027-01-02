# Handoff: config runtime migration (2027-01-02)

## Scope

Move generic config file loading, schema defaults, validation, locking, backup and atomic writes into `@mystery4f/pi-settings`, and reduce `pi-dual-mem` to its schema adapter plus business rules.

- `pi-dual-mem` ADR-0142: `docs/adr/0142-move-config-runtime-into-pi-settings.md`
- `m4f-pi-libs` ADR 0003: `docs/adr/0003-schema-driven-config-files-defaults-and-validation.md`

## Changes

- `pi-dual-mem`: deleted `src/config-catalog.ts` and `src/ui/config-schema.ts`; schema defaults are the single field table (`src/config-schema.ts`, `src/config-defaults.ts`, `src/config-validators.ts`); `src/config.ts` and `src/config-writer.ts` use the shared loader/defaults/lock/write layer; `src/file-lock.ts` re-exports the library lock; schema default keys added for domain collections and project aliases.
- `m4f-pi-libs/packages/pi-settings`: added `src/config-store.ts` (schema defaults, document validation, file loading, default filling, draft loading, backup/atomic writes and locking), moved `file-lock.ts` from the host, exported the new API and documented it in the package README.

## Verification

- `pi-dual-mem`: `npm run verify` → exit 0; 155 test files, 1697 passed, 1 skipped; check/lint/english/docs/commands passed.
- `m4f-pi-libs`: `npm run check`, `npm run lint`, `npm run test`, `npm run build` → exit 0; 9 pi-settings test files, 78 passed.

## Independent review

- Reviewer: fresh-context read-only `reviewer` subagent (run `a9e8c6c0-9b6c-4937-a955-99e9a3abf7f6`), staged diff `/home/shui4/.pi/agent/git/github.com/mystery4f/pi-dual-mem/.tmp/review-config-runtime.diff`.
- Base range: `pi-dual-mem` 3bd59b9 → staged config-runtime changes; `m4f-pi-libs` 7584775 → staged pi-settings changes.
- Findings: **no blocking findings**. Verdict: **APPROVE**.
- Non-blocking notes and resolution:
  - Default key order moved `dataDir` last; fixed in `src/config-schema.ts` to keep `dataDir` first and added a regression assertion.
  - Lock contention error type/message drift for `fillConfigDefaults`/`saveConfigDraft` and unreadable-file behavior differ from the old host locks; the library returns structured failures and keeps retry/timeouts, accepted as the safer shared contract.
  - Enums/ranges in `src/config-validators.ts` still mirror schema values for runtime validators; the schema remains the source for panel/defaults and parity tests cover defaults/validation.
  - Stale prose in older ADRs still names the deleted catalog; historical ADRs are not rewritten.
