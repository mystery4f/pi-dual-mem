# ADR-0056 — Dream prompt optimization: tool-mode capture previews and lean library index

## Background

Each dream round sends `buildDreamInstructions({ tools })` as the system prompt and `buildDreamPrompt(input, { tools })` as one user message containing `<memory-data>`. After ADR-0050 split instructions from the payload, a real round on this project still sent about 51,332 characters: 8,234 characters of instructions plus a 43,098-character user message. The operator asked for an actual reduction and asked whether the dream framework (`@earendil-works/pi-durable`) supports JSON Schema structured output so the answer could be smaller and validated.

Measured with real project data (6 scan-window captures across 3 sessions, 109 library entries across 7 libraries, 17 provisional candidates, 0 rejections, capture window 300):

| Part | Before (chars) |
| --- | ---: |
| Instructions (`tools: true`) | 8,234 |
| Prompt `<memory-data>` | 43,098 |
| — Run summary | 452 |
| — Deterministic findings | 495 |
| — Defined shared domains | 605 |
| — T0 captures (6 records, full text and thinking) | 13,012 |
| — Provisional candidates | 4,079 |
| — Recent rejections | 56 |
| — Memory libraries (109 entry lines) | 24,366 |
| Total instructions + prompt | 51,332 |

Section values include their trailing newline; the prompt total includes a 19-character trailing gap after the last section.

Framework capability checked in the installed packages:

- `@earendil-works/pi-durable/dist/harness/types.d.ts:378-381`: `structuredOutputSchema` describes a tool result's `structuredOutput` for programs that call the tool; it does not constrain the model's final answer.
- `@earendil-works/pi-ai/dist/types.d.ts:554-559`: the `json_schema` variant of `ConstrainedSamplingConfig` is a per-tool provider-side constrained-sampling option (strict tool arguments), not a response format.
- `@earendil-works/pi-ai/dist/types.d.ts:110-160`: `StreamOptions` has no response schema / `responseFormat` field; generation is a stream of text and tool calls.
- The dream final report is already a tool argument (`dream_finish_dream({ report })`) whose JSON Schema comes from the tool definition.

Cache retention is available through `cacheRetention?: "short" | "long" | "none"` (`@earendil-works/pi-ai/dist/providers/model-schema.d.ts:10`, default `"short"` in `StreamOptions`, `types.d.ts:137-142`); `src/dream-durable.ts` already exposes `DurableDreamRuntimeOptions.cacheRetention` and defaults to `"short"`.

## Decision

Apply two tool-mode reductions in `src/dream.ts`, keeping prompt-only mode byte-compatible with the full payload:

- Preview scan-window capture `text` and `thinking` blocks at `DREAM_CAPTURE_PREVIEW_CHARS = 200` characters per block when `tools` is enabled. Longer blocks get a trailing `...[truncated: showed 200 of N characters; call dream_read_capture with id <id> for the full text]` pointer; short strings are unchanged. `dream_read_capture` already returns the complete content, and `dream_search_captures` already uses the same preview budget. Capture records, session grouping, scan-window admission, and `tool` record lines are untouched.
- Omit per-entry usage counters from the `<memory-data>` library index in tool mode. Tool-mode lines keep `category` and `provenance`; prompt-only mode (no dream tools) keeps the previous usage metadata. Never-used and over-budget findings remain in deterministic findings, `dream_search_memories` filters on usage, and `dream_read_memory` returns usage counts. Update the tool-mode workflow bullets to state both pointers explicitly (usage through `dream_search_memories`; truncated or out-of-window captures through `dream_read_capture` / `dream_search_captures`).

After (same input replayed from the six baseline capture records):

| Part | Before (chars) | After (chars) | Change |
| --- | ---: | ---: | ---: |
| Instructions (`tools: true`) | 8,234 | 8,513 | +279 |
| Prompt `<memory-data>` | 43,098 | 24,079 | -19,019 (-44.1%) |
| — Run summary | 452 | 452 | 0 |
| — Deterministic findings | 495 | 495 | 0 |
| — Defined shared domains | 605 | 605 | 0 |
| — T0 captures | 13,012 | 2,275 | -10,737 (-82.5%) |
| — Provisional candidates | 4,079 | 4,079 | 0 |
| — Recent rejections | 56 | 56 | 0 |
| — Memory libraries | 24,366 | 16,084 | -8,282 (-34.0%) |
| Total instructions + prompt | 51,332 | 32,592 | -18,740 (-36.5%) |

Instructions grew 279 characters because the workflow section now explains where entry usage and full capture text live; that wording is part of the same tool-turn reduction.

## Rejected options

- Use JSON Schema structured output for the dream final answer: not supported by the installed pi-ai/pi-durable response seam (evidence above). The report already travels through the `dream_finish_dream` tool schema. Faking a response schema or replacing the tool contract was rejected.
- Change the default `cacheRetention` from `"short"` to `"long"`: only helps providers with extended retention and doubles cache writes there; the option already exists on `DurableDreamRuntimeOptions`, so keep the default unchanged.
- Drop the library index entirely: rejected in ADR-0050; forces tool reads before any curation decision.
- Omit scan-window captures from the payload: admission rules expect the model to see the current window and the payload already bounds full history to that window.
- Put static/deterministic payload sections before dynamic ones purely for caching: the system instructions are already the stable prefix; the remaining payload changes every round.

## Consequences

- Tool-mode rounds send roughly one third fewer characters on real data, mainly by moving verbose capture bodies and per-entry usage behind existing read tools.
- Prompt-only mode (tests, fallback) still receives the full metadata and untruncated capture text, so byte-identical behavior without tools is preserved.
- A tool-mode reader must call `dream_read_capture` for truncated blocks and can rely on deterministic findings plus `dream_search_memories` before consulting usage counts.
- No README, persistence architecture, or skill text describes these payload internals; docs changes are limited to this ADR.
