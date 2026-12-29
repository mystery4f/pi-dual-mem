# ADR-0118 — Batch dream search queries and lock the finish reminder

## Background

Successful dream rounds repeat searches (for example 4 documentation searches and 4 memory searches in one round), each call spending one tool turn in a bounded loop. Recent failed rounds stopped after 8, 16 or 5 tool calls without calling `dream_finish_dream`. After ADR-0117 the tool descriptions plus parameter schemas had only 112 characters of headroom under the 8,000-character budget, and `buildDreamInstructions()` had 50 characters left under the 12,000-character budget.

## Decision

- `dream_search_docs` and `dream_search_memories` accept an optional `queries` parameter (`Type.Optional(Type.Array(Type.String()))`) alongside the existing `query`. `query` becomes optional on `dream_search_docs` so batched calls validate without it.
- `queries` takes precedence: when `queries` contains at least one non-empty string, `query` is ignored; `query` is used only when `queries` yields no non-empty entry. Repeated queries are deduplicated after trimming, case-insensitively, keeping the first occurrence, before effective queries are counted. With more than one effective query, each section is prefixed with `query "<query>":` and sections are joined in request order. A single effective query, whether passed as `query` or a one-element `queries`, returns the existing unlabelled output unchanged. Filters (`scope`, `domain`, `category`, `provenance`, `usage`, `since`, `before`, `limit`, `offset`) apply to every query in the batch. A `dream_search_docs` call with neither a non-empty `query` nor a non-empty `queries` entry fails with an error naming both parameters.
- Compact description wording keeps descriptions plus schemas at 7,963 characters, at most 8,000.
- The output contract ends with the explicit reminder "Hard reminder: the final answer must be the dream_finish_dream call itself; never end with a prose or plain-text reply, and never write prose before calling it." A prompt test locks the reminder.

## Rejected options

- **Keep one query per call**: repeated calls waste turns in the bounded tool loop batching is meant to save.
- **Add a separate batch-search tool**: adds a tool slot, description and schema to a budget with 112 characters free; an optional parameter costs less.
- **Accept one string with separators**: breaks queries containing the separator and gives the model no typed array.

## Consequences

- Multi-query searches cost one tool turn and return labelled sections in request order.
- Single-query callers keep identical output.
- The tool description budget has 37 characters of headroom; further schema additions require trimming existing text.
