# ADR-0058 — Layered dream disclosure: run header, tool-only output and per-round reset

Status: implemented; the per-round reset part is superseded by ADR-0060 (continuous dream conversation with automatic compaction and manual reset). Layered disclosure and tool-only output remain in force.

## Background

ADR-0050 and ADR-0056 reduced the dream prompt by previewing captures and trimming the library index in `<memory-data>`, but every round still embedded the whole scan-window payload and the full memory index. That payload grows with the number of captures, entries and candidates, and stale session context could carry data from a previous round into the next. The dream model could also finish with legacy JSON or plain text instead of the tool contract, and the two prompt modes (`tools: false` / `tools: true`) kept a second output path that no real round uses.

## Decision

- Keep one dream system instruction path: `buildDreamInstructions()` takes no arguments and always describes the read-only tool loop and the tool-based output contract. The prompt-only JSON output path is removed.
- Start every round with a bounded prompt: an optional quoted `<round-request>` plus a `<run-header>` block carrying the project identity, active shared domains with their descriptions, scan-window boundary and deterministic findings summary. Full captures, memory entries, candidate lists, library indexes and document bodies stay out of the prompt.
- Read investigation data only through the read-only dream tools (`dream_search_captures`, `dream_read_capture`, `dream_search_memories`, `dream_read_memory`, `dream_search_docs`, `dream_read_doc`, `dream_list_candidates`, etc.). `dream_search_captures` defaults to `scope: "window"`; out-of-window archive search requires an explicit `scope: "history"`.
- Submit reports and proposal bundles only through the dream tools. `dream_finish_dream` validates and persists the report, returns a result that terminates the turn, and rejects calls that omit it; a legacy JSON or plain-text final answer is rejected, naming any staged proposal bundles that were not saved.
- Reset the durable dream session on every round and inject only the generated bounded journal handoff (when a prior dream journal exists) as session context. Remove persisted cross-round conversation reuse from the round lifecycle.
- The dream transcript parser recognizes `<run-header>` as quoted data and keeps reading legacy `<memory-data>` transcripts as quoted data.

## Rejected options

- **Keep the full `<memory-data>` payload and trim fields further**: the payload size still grows with the user's memory corpus, whereas tools can page and filter on demand.
- **Force a mandatory first tool call**: tool descriptions and instructions already direct the model; enforcing a call sequence adds state and failure modes without changing the available data.
- **Keep the legacy JSON/plain-text finish fallback**: it bypasses the validated `dream_finish_dream` boundary and silently drops staged proposals.
- **Reuse one durable session context across rounds**: old payloads and tool results accumulate and compete with the current round's run header and evidence.

## Consequences

- Dream prompt size depends on the bounded run header and active domain list, not on the number of stored entries or captures.
- Tool calls are required to inspect memories, captures, docs and candidates; callers must handle bounded tool results and explicit history scope for archived captures.
- Existing dream-view transcripts from before this change remain readable.
- Supersedes the prompt construction and tool-mode split parts of ADR-0050 and ADR-0056; their bounded preview/context budgets remain implemented in the dream tools.
