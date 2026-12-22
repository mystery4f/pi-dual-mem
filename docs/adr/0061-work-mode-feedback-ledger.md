# ADR-0061 — Cross-project work-mode feedback ledger

## Background

Dream runs can return `workModeComplaints`: concrete obstacles the dream model hit (misleading instructions, tool schema limits, truncated results, context/turn budgets, confusing data layout). Today those complaints appear only in the per-run report under `<dataDir>/dreams/` and in the completion notification. They are easy to lose after the run, and reviewing them across projects meant opening reports one by one.

## Decision

- Store complaints in an append-only JSONL ledger at `<dataDir>/feedback/work-mode.jsonl`, owned by `WorkModeFeedbackStore` in `src/work-mode-feedback.ts`. Each record carries `version: 1`, `at` (UTC ISO timestamp), `projectKey`, `model` (`<provider>/<id>`), `reportPath` and the non-empty `complaints` array, using the same item and length limits as the dream tool.
- Append one record from the successful completion path of a dream run when `workModeComplaints` is non-empty, after the report is written. A ledger write failure warns and is recorded in the run warnings without failing the run or suppressing the report.
- Add a read-only `/dual-mem feedback [n]` view (default 10 records, integer 1–50) that prints each record's timestamp, project, model, complaints and the ledger path. There is no deletion or clear subcommand.
- Keep the module free of pi/UI imports and never inject ledger content into prompts.

## Rejected options

- **Store complaints as memory entries**: they are plugin-maintenance feedback, not durable user or project facts; putting them in libraries would pollute prompts, indexes and capacity.
- **Keep complaints only in per-run reports**: reports are per project and per run, so there is no single cross-project list and a run's complaints are lost from view once another report arrives.
- **Store only in the project's self domain**: hides cross-project friction and mixes maintenance notes into memory stores that the user curates.
- **Analyze complaints automatically now**: automatic aggregation or issue filing adds a model/network dependency and is outside the requested reviewable ledger.

## Consequences

- One durable cross-project list survives report pruning and is readable with `/dual-mem feedback`.
- The ledger is append-only and grows without automatic pruning; users may archive or delete old lines manually without affecting dream reports, entries or checkpoints.
- Dream run retries cannot duplicate a record because only the successful completed path appends one.
- No automatic analysis is performed; the user reviews the list and applies plugin fixes.
