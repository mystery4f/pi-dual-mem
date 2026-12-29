# ADR-0121 — Dream run cost accounting and mode-aware view

## Background

Dream run records stored only a top-level `modelCalls` count (1 when the executor started) used by the per-project daily cap (ADR-0107). They did not record how many assistant answers and tool results a run actually produced, its prompt size, or its run mode (`full` or `light`, ADR-0119). As a result `/dual-mem dream-stats` could not show per-mode cost averages, and `/dual-mem dream-view` mixed conversations from both modes into one transcript. Run records are persisted JSON files shared by the daily cap and the stats command, while the view reads pi-durable transcripts and runtime documents written by both modes.

## Decision

### Run record cost

- Persist an optional `cost` object `{ modelCalls, toolCalls, promptChars, estimatedTokens }` on every dream run record. `modelCalls` sums `pi.assistant` entries and `toolCalls` sums `pi.tool-result` entries appended after the attempt's entry marker in the run's own conversation. `promptChars` and `estimatedTokens` keep the largest instructions-plus-prompt size measured across attempts. `estimatedTokens` uses the injection estimator, so it is a deterministic approximation rather than a provider-reported token count.
- The top-level record `modelCalls` keeps its existing daily-cap meaning: executor starts, 1 when the executor ran and 0 otherwise. It is not redefined to equal `cost.modelCalls`. `/dual-mem dream-stats` labels the top-level total `executor starts`, while per-mode labels report averages of the measured `cost` fields (`avg model calls` counts assistant answers).
- Cost accumulates across provider and validation retries: assistant/tool call counts sum per attempt, and prompt chars/tokens take the maximum. Prompt cost is recorded before the context-window check so an oversized-prompt failure still carries its measured prompt size. Entry counts are collected best effort on the success path and again on the failure/timeout path when the success path has not counted them, before cost is attached to the error.
- Legacy records without `cost` parse as runs with no cost record and contribute no cost averages. Skipped runs are excluded from cost averages; `costRuns` counts non-skipped runs that carry a cost object.
- Records store an optional `mode` (`full` or `light`); records without `mode` count as `full`.

### Mode-aware dream view

- Runtime project keys (`projectKey` for `full`, `projectKey::light` for `light`) map conversations to their mode. `/dual-mem dream-view [full|light]` passes an optional explicit mode.
- Without an explicit mode, the view selects the mode with the latest durable activity: the maximum entry timestamp and entry id across that mode's conversations, plus runtime checkpoint `updatedAt` and `lastSuccessAt`; metadata presence is the fallback. Exact ties prefer `full`.
- The selected mode filters displayed conversations, transcript entries and checkpoints, and the panel title marks the selected mode. All project-key labels, runtime documents and progress remain visible.
- A document-scan or document-fetch failure must not prevent conversation reading: conversations are still scanned independently, document summaries read so far stay populated, and the failure result hands back partial data (conversations, entries, documents, checkpoints, progress) like other scan failures.

## Rejected options

- **Redefine top-level `modelCalls` to count assistant answers**: this would break the daily call cap, which sums executor starts per mode.
- **Store only aggregate per-mode stats without a per-run cost record**: averages could not be recomputed for another time window and failed runs could not be audited individually.
- **Sum prompt sizes across retries**: the prompt is re-sent per attempt, but the context-window footprint that matters is the largest prompt; summing would overstate it. Assistant and tool work is summed because each attempt actually spends it.
- **Show both modes merged in the view**: this conflates stale and active conversations and hides which checkpoint/mode is current.
- **Prefer light on a tie**: `full` is the legacy key and default mode; choosing light would flip old projects on equal timestamps.

## Consequences

- Existing daily-cap behavior and legacy run records remain unchanged; old records still appear in `dream-stats` without cost averages.
- `dream-stats` keeps total executor starts and adds per-mode averages computed from measured cost records; skipped and legacy records are excluded from cost denominators.
- `dream-view` opens the latest active mode, pins `full` or `light` on request, and keeps partial transcript data when a document scan or fetch fails.
- Tests covering these decisions: `test/unit/dream-durable-execution.test.ts`, `test/unit/dream-run-records.test.ts`, `test/unit/dream-stats-command.test.ts`, `test/unit/dream-view.test.ts`, `test/unit/dream-view-command.test.ts`.
- Real full-vs-light cost measurements and caveats are recorded in [docs/dream-cost-measurement.md](../dream-cost-measurement.md).
