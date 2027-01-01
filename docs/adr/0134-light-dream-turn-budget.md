# ADR-0134 — Light dream turn budget and turn_limit retry

## Background

ADR-0119 set the light session-end dream cap at 8 tool turns (`DREAM_LIGHT_MAX_TOOL_TURNS`) and left the full cap at 32. A light run on a session whose scan window held 133 records (69 assistant and 64 user captures) spent all 8 turns on read-only calls — `dream_search_captures` paged four times, `dream_search_docs` twice, `dream_search_memories` once, `dream_read_memory` twice — and never staged a proposal or called `dream_finish_dream`. The run ended as `turn_limit ("8 turns")`.

Two problems compounded it. The light instructions omitted the "Limited turns: batch calls, stop reading once evidence suffices" line that the full instructions carry, so the model was given half the budget with no warning to be stingy. And the retry loop treated `turn_limit` as a retryable provider error: each retry reset the conversation and started over from zero turns, so three attempts repeated the same 8-turn read sequence and recorded `after 3 attempts` without any chance of succeeding.

## Decision

- Raise `DREAM_LIGHT_MAX_TOOL_TURNS` from 8 to 16 (`src/dream-mode.ts`), superseding the 8-turn line of ADR-0119. Full stays at 32.
- Give the light instructions their own "Limited turns" bullet: batch calls, stop reading once evidence suffices, never re-read the same data, call `dream_finish_dream` promptly (`src/dream-prompt.ts`).
- Make a `turn_limit` failure non-retryable. `DreamExecutorError` carries a `retryable` flag (default true); the `dream model returned no answer: turn_limit` throw sets it to false, and `isRetryableDreamFailure` returns false for it, so the run fails after one attempt instead of burning three budgets.

## Rejected options

- **Keep 8 turns and only add the prompt warning**: the window's captures alone need several paged searches before the model can propose anything; a warning cannot make an 8-turn budget fit a 133-record window.
- **Keep retrying `turn_limit`**: the retry resets the conversation and repeats the same deterministic read path, so it only burns model calls; a manual `/dual-mem dream-retry` remains available after a model or prompt change.
- **Inject a wrap-up nudge before the last retry attempt**: more machinery than the failure justifies, and it still needs a retry to exist.

## Consequences

- Light session-end runs have twice the tool-turn budget and a prompt that tells the model to stop reading early.
- A `turn_limit` failure reports `Dream failed: dream model returned no answer: turn_limit ("16 turns")` with no `(after N attempts)` suffix and one attempt in the run record.
- Tests asserting the light cap and the turn_limit retry path change: the cap is 16, and a turn_limit loop makes one attempt with 2×maxToolTurns model calls instead of three.
