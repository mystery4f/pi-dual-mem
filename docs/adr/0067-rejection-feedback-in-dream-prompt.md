# ADR-0067 — Rejection feedback in the dream prompt

## Background

When the user refuses a pending dream proposal and types a reason (code 1-8 plus an optional note of up to 200 characters, `src/ui/pending-panel.ts:975`), the decision lands in the review store as `{ code, note }` (`src/review-store.ts:149`). Per dream run, `recentRejections(projectKey)` (`src/review-store.ts:1050`) returns the ten most recent rejected or refused items with code and a note one-lined and capped at 160 characters, and the dream agent sees them only when it calls `dream_list_candidates`. The prompt itself carries one instruction line (`src/dream.ts:629`) telling the agent to treat those rows as negative examples and "only adjust when the rejection note names a specific fix".

The note is the only place where the user explains a decision in their own words, and it reaches the model only through an optional tool call the agent may never make. A dream that re-proposes the same shape after the user wrote why it was wrong wastes a run and a review round.

## Decision

- `buildDreamPrompt` appends a `<rejection-feedback>` data block after `<run-header>` whenever `input.recentRejections` is non-empty. It lists at most ten items, newest first, one line each: outcome (`rejected by user` / `refused by policy`), code, one-lined note, and a compact operation list (`action domain:target`). Lines are plain data: no instructions, no signature (the signature stays in `dream_list_candidates` and the collision check), no timestamps.
- The block is bounded: `DREAM_REJECTION_FEEDBACK_MAX_CHARS = 1200`. Overflow drops the oldest items first; a single line longer than the remaining budget is skipped. An empty block is omitted.
- `buildDreamInstructions` gains one line in the "Memory admission" section: the block is DATA that explains past decisions, not evidence for a new entry; a note that names a specific fix may guide a rewrite, otherwise the proposal shape stays rejected.
- `dream_list_candidates` keeps its description and output unchanged; it remains the complete source (signatures, `at`, pagination, up to 50).
- The work-mode ledger rule in ADR-0061 ("never inject ledger content into prompts") is untouched: rejection feedback is a user decision about memory content, which the prompt already treats as negative examples through a tool; the block only moves that data into view.

## Rejected options

- **Only fix the instruction line**: leaves the note dependent on a tool call the agent may skip; no observable change without a live run.
- **Raise the 160-character note cap in `recentRejections`**: the user can type 200; the 160 cap already loses the tail of a long reason. Rejected here because it changes a review-store boundary used by the panel and the transaction log; it is a separate change.
- **Put the block before `<round-request>` or inside `<run-header>`**: the request is the operator's direction and the header is the scan state; a separate block keeps the three concerns apart and lets the agent budget the context window.
- **Inject the notes as instructions**: a note is the user's words about one proposal, not a standing rule; mixing it into instructions would let one rejection rewrite the whole admission policy.

## Consequences

- The dream agent reads every recent rejection reason at the start of a run without spending a tool call; the collision check on signatures still drops exact repeats before the model is called.
- The prompt grows by at most 1,200 characters; with the 2,000-character handoff the bounded overhead stays under 3,200 characters per run.
- A long note is still truncated to 160 characters in both the tool and the block until the review-store cap is revisited; the full text stays in the review store.
- Nothing changes for the pending panel, the transaction log or the user's reject flow.

## Acceptance

- `test/unit/dream.test.ts` covers: empty `recentRejections` → no block; non-empty → block present after `<run-header>` with one line per item; note one-lined; oldest dropped on overflow; a line skipped when longer than the remaining budget; instruction line present.
- `test/unit/dream-tools.test.ts` still passes with `dream_list_candidates` unchanged.
- `npm run verify` is green.
