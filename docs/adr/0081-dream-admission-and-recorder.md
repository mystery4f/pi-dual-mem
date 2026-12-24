# ADR-0081 — Dream proposal admission and run recorder modules

## Background

ADR-0077 split `src/dream.ts` into four modules and left `runDream` as the one place that touches stores, files, the dream lock and the pending queue. `src/dream-run.ts` then carried an approximately 800-line run script with mutable closure state (`roundRequest`, `consumedCarriedRequest`, `runSteers`, `checkpoint`, `snapshotUnreadable`, `progressRecord`), a `writeJournal` closure called from five sites, four hand-built failure report objects and an inline proposal admission loop. The admission loop combined signature deduplication, prior rejection and refusal collisions, quarantine scanning, unsafe-content skips, active pending and refused candidates, resolved-during-run skips, domain resolution, provisional saves and pending-write enqueueing, so every admission rule and counter could only be exercised through a full `runDream` with real stores. The report file was still written through a temporary file and rename with an abort check between them; ADR-0065 anticipated moving that site to `atomicWrite`.

## Decision

- Add `src/dream-admission.ts` exporting `admitDreamProposals(input)`, which owns every per-proposal refusal and ordering rule and returns one outcome shape `{ queued, duplicates, refusedCollision, quarantined, skipped, notes, warnings, savedIds }`.
  - The input carries the proposals, active candidates, recent rejections, initial active signatures, a domain resolver, a provisional store seam, the pending queue seam, a quarantine seam, the scan counts, the candidate execute and reject callbacks used by queued pending writes, and a `beforeWrite` ownership/lock/abort guard.
  - The module owns the proposal location, description and location-label helpers and applies the rules in the existing order: same-response signature deduplication, prior rejection or refusal collision, quarantine scan and record, unsafe-content skip for upserts, active refused collision, active pending duplicate, resolved-during-run skip, domain resolution, provisional save, refused-after-save collision, pending-write enqueue.
  - It has no pi-core, filesystem or config dependency and takes all state through the seams, so fake stores can drive every branch and counter directly.
- Add `src/dream-run-recorder.ts` with three responsibilities:
  - `createDreamRunRecorder(options)` owns journal loading and merging: it resolves the carried pending request, exposes the round request and executor steers, merges placed steers, unplaced steers, carried pending requests and the bounded report excerpt into each terminal journal write, and turns a journal save failure into an advisory warning plus notification.
  - `buildDreamRunReport(input)` is the single result builder for every return path (lock contention, recovery failure and recovery-only completion, executor failure, report failure, success and cancellation). Optional fields are included only when supplied so every path keeps the same key presence it had before.
  - `buildDreamReportFile(input)` renders the report markdown and `publishDreamReport(input)` publishes it through `atomicWrite` from `src/file-lock.ts` with an abort check before and after the write.
- `runDream` keeps the lock, scan, library and input assembly, executor call, admission invocation, checkpoint and archive writes, work-mode feedback write, progress reporting, notices and final counters. It no longer builds failure reports or writes the journal or report file itself.
- `DreamRunReport` moves to the recorder module and is re-exported as a type from `src/dream-run.ts` so existing import sites keep working. The dependency graph stays one-way and acyclic: `dream-admission` and `dream-run-recorder` sit below `dream-run` and do not import it.
- Runtime behavior stays identical: notification text and severity, journal contents, report file content, pending-write shape, state writes, ordering and counters are unchanged.

## Rejected options

- **Keep the admission loop inline and extract only pure helpers**: the counters, ordering and side effects stay coupled to `runDream`'s closure, and no test can exercise quarantine, save failures or resolved-during-run skips without a full dream run.
- **Return admission decisions and let `runDream` build pending writes**: that splits the queued pending-write shape from the admission rules and leaves the queue wiring untested; passing execute and reject callbacks keeps one module responsible for the decision and its enqueue.
- **Keep four hand-built failure report objects**: repeated object literals drift when a new counter is added; one builder with optional fields keeps key presence and defaults in one place without inheritance or a report class hierarchy.
- **Keep the dream report on its own temporary-file-plus-rename path**: ADR-0065 decided every overwrite write goes through `atomicWrite`; using the shared primitive removes the last duplicate write path and its stale consequence.
- **Add an abort signal parameter to `atomicWrite`**: the shared write primitive stays generic for every store; the recorder checks the signal before and after the call, which matches the previous observable behavior for pre-write and post-write aborts.
- **Change admission ordering, messages, journal fields or report shape while moving code**: out of scope; this is an extraction pinned by the existing run tests plus new direct unit tests.

## Consequences

- `src/dream-run.ts` shrinks to run orchestration and composition, while admission policy and run recording each live in one deep module.
- `test/unit/dream-admission.test.ts` covers every admission rule, precedence, counter, note, warning, saved id and write-guard call site through fake stores; `test/unit/dream-run-recorder.test.ts` covers the single report shape, report rendering, atomic publishing and abort handling, and journal merge rules.
- Future changes to refusal ordering or counters belong in `src/dream-admission.ts`; changes to journal merge, report shape or report publishing belong in `src/dream-run-recorder.ts`.
- The dream report now uses `atomicWrite`, closing the exception ADR-0065 recorded for `src/dream.ts`.
- `npm run verify` covers the extraction through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
