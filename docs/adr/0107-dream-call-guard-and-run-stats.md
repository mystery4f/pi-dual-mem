# ADR-0107 — Dream model-call guard, daily cap and run statistics

## Background

Dream cycles are the only feature that spends model quota on its own. Product evidence showed hundreds of reports under `<dataDir>/dreams/`, many with no deterministic findings and a model answer saying nothing changed, still costing one model call each; failed runs retried over the same small capture window; and session-end dreaming defaulted to on in an older configuration while its idle poll armed a 100 ms timer. The run recorder wrote reports, but there was no summary view, no deterministic pre-check before the executor, and no per-project daily ceiling.

## Decision

- Add pure pre-flight guard `shouldCallModel(input)` in `src/dream-call-guard.ts`. It runs after the capture scan and before the executor call, using only local state: current scan-window capture ids, pending candidate signatures and pending proposal-bundle ids, the previous terminal run's cursor, today's recorded model calls and the configured limit. An explicit round request bypasses the idle check but not the daily cap.
- Store the attempt cursor in `DreamCheckpoint` (`lastAttemptCaptureIds`, `lastAttemptCandidateKeys`). A completed run records the scanned window and the post-admission candidate keys; a failed model run records the attempted window and pre-run candidate keys without archiving captures. Therefore a retry on the same window is skipped instead of double-consuming it, while a new capture or candidate makes the window eligible again; a successful run archives the window once.
- Add `<dataDir>/dreams/runs/` with one JSON run record per terminal run, owned by `src/dream-run-records.ts`: `at`, `projectKey`, `outcome` (`completed`, `failed`, `skipped`), `modelCalls`, optional `model`, `reason`, `error`, `candidatesProduced`, `scanned`, `consumed` and `reportPath`. Completed, failed and guard-skipped runs write one record; cancellations still write none.
- A guard-skipped run makes no model call: it writes a small Markdown report with the reason, writes a journal run with outcome `skipped` and `skipReason`, writes a skipped run record (`modelCalls: 0`), and returns `ok: true` so session-end and nightly triggers advance their baseline rather than retrying. `/dual-mem dream-retry` accepts `failed` and legacy `skipped` journal entries without `skipReason`, not guard-skipped runs.
- Add `dream.dailyCallLimit` to the config catalog, schema and parser: positive integer, default 10. The cap counts run-record `modelCalls` for the same project on the same local calendar day; reaching it skips the round with skip reason `daily-call-limit` and writes that reason in the report and run record.
- Change the session-end idle poll base from 100 ms to 1 s (`DREAM_SESSION_END_POLL_MS`) and keep the 60 s cap through `nextSessionEndIdleDelayMs`; idle ticks chain one timer and stop growing at the cap. `dream.sessionEnd.enabled` stays false by default (catalog, schema and parser).
- Add read-only `/dual-mem dream-stats` (`src/commands/memory-dream.ts`) that reads the run records from the last 7 days and prints runs, model calls, failures, skipped runs, candidates produced, models used and the run-record directory. Numbers come from the same files the daily cap reads, so the summary reconciles with the run directory.

## Rejected options

- **Add the guard inside the executor or the provider adapter**: a skip must not open a model turn, write candidates or archive captures; reasoning before `executor.run` makes the zero-call guarantee structural.
- **Treat provider-internal retries as separate daily calls**: the run record counts one executor invocation as one model call; provider retry attempts stay an executor detail and would double count without adding a separate quota model.
- **Track candidates by comparing the whole pending pool every run**: a run creates pending candidates; counting those as new input would trigger another run immediately. The cursor stores the post-admission keys so produced candidates are not re-triggering input.
- **Persist skip state in a separate sidecar**: the run record files and checkpoint already carry outcome and cursor; a second file would create another state that can drift and another Syncthing conflict family.
- **Parse Markdown reports for statistics**: failed runs have no report file and older reports lack outcome/model-call fields; a dedicated JSON run record per terminal run reconciles one-to-one with the run directory.
- **Keep the 100 ms session-end idle poll**: an idle session would still wake ten times per second before backing off; starting at one second matches the shared-state poll cadence and keeps the same 60 s ceiling.
- **Let a failed retry call the model on the same window**: that is the repeated-spend path the ticket removes; a new capture, a new candidate or an explicit operator request reopens the window.

## Consequences

- Empty and idle rounds make zero model calls and still leave an explicit skipped report, journal entry and run record.
- Per-project model calls are bounded by `dream.dailyCallLimit` per local day; changing the limit changes the next run, with no migration.
- `/dual-mem dream-stats` shows the same counts as the files under `<dataDir>/dreams/runs/`; unreadable or foreign files are ignored.
- Existing checkpoints without attempt fields fall back to `lastScannedIds`; a project with prior successful rounds treats its current pending candidates as the legacy baseline instead of triggering an extra run on upgrade.
- Unit coverage lives in `test/unit/dream-call-guard.test.ts`, `test/unit/dream-run-records.test.ts`, `test/unit/dream-guard.test.ts`, `test/unit/dream-stats-command.test.ts` and `test/unit/dream-session-end.test.ts`; `npm run verify` covers typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
