# ADR-0050 — Compact dream prompt and system-prompt instructions

## Background

Every dream run sends `buildDreamPrompt` as a single user message. The message mixes static instructions with dynamic data and includes the complete T0 capture history (including assistant thinking) plus every memory entry's full body. The prompt therefore grows with project history and library size, inflates every run's input cost, and hides the operating rules inside the quoted data payload. Recent reports also show the model frequently returns report-only legacy JSON without staging proposals, even when curation is warranted.

## Decision

- Split the prompt into static instructions and dynamic data. Add `buildDreamInstructions({ tools })` in `src/dream.ts`; pass the result as pi-durable `agentConfig.instructions` so it lands in the system prompt. `buildDreamPrompt` keeps only the dynamic `<memory-data>` payload in the user message.
- Make the instructions rule-oriented with short headings: data boundary, memory model and placement, tool contract, workflow checklist, admission and curation rules, output contract. In tool mode the output contract requires finishing with `dream_finish_dream({ report })`; do not advertise the legacy JSON path. Prompt-only mode (no `dreamTools`) keeps the legacy JSON contract.
- Add a proactive checklist to the workflow: inspect scan-window captures, duplicates/similar findings, contradictions or outdated entries, and candidate triggers; stage proposals for evidence-backed findings; when returning report-only, state what was checked and why nothing qualified.
- Compact the user payload. `buildDreamPrompt` carries:
  - run summary (project key/root, active shared domains, capture window size, T0 counts);
  - deterministic findings;
  - defined shared-domain catalog;
  - only T0 captures marked in the current scan window, grouped by session as before;
  - provisional candidates and recent rejections;
  - a one-line-per-entry library index (name, description, category, provenance, usage) without bodies.
  Full T0 history and memory entry bodies remain available through the existing read-only tools (`dream_search_captures`, `dream_read_capture`, `dream_search_memories`, `dream_read_memory`). Instructions require reading an entry body before rewriting, merging, or deleting it.
- Account for the system instructions in every context budget. `assertDreamPromptFitsContext`, `dreamHandoffBudget`, and `computeDreamToolResultBudget` use `instructions.length + prompt.length`. Dream view keeps `splitDreamPrompt` for historical transcripts.
- Update tests for the compact payload and system instructions, and document the split in the README dream section.

## Rejected options

- Rewrite the single prompt more tersely only: saves words but keeps full history and entry bodies, and leaves rules inside data.
- Move dynamic data into the system prompt: puts growing quoted content in the static prompt and weakens the data boundary.
- Drop the library index entirely: forces a tool read before any curation decision and burns tool turns on entries the model never needs.
- Remove legacy JSON support completely: the prompt-only runtime seam and existing tests rely on it; tool mode simply stops advertising it.
- Raise the tool-turn cap or switch models: does not address prompt size, role separation, or output behavior.

## Consequences

- System prompt grows by the fixed instruction text; the user message shrinks to the scan window and library summaries. The prompt is no longer unbounded by full capture history and entry bodies, though scans and findings still scale with the configured window and libraries.
- Token and context budgets include instruction text; tight-window tests must size windows from instructions plus prompt.
- Tool mode relies on the model calling `dream_read_memory` / dream capture tools for details; the instructions explicitly require body reads before curation.
- Legacy JSON remains accepted for prompt-only runs and tool-mode fallback, but is not advertised to tool-equipped runs.
- Real-model behavior change is not verified by unit tests; an eval run requires explicit user consent and a named model.
