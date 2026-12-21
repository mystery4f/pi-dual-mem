# ADR-0052 — Dream-run round request

## Background

`/dual-mem dream-run` starts one manual dream cycle for the current project. The command previously rejected any trailing text, so an operator who wanted this round to focus on a particular area, ADR, duplicate cluster or library had no way to say so without editing stored memory or adding standing configuration.

## Decision

- `/dual-mem dream-run <request...>` joins everything after the subcommand with single spaces and trims it. Whitespace-only text means no request and behaves exactly like the existing command. `DREAM_ROUND_REQUEST_MAX_CHARS = 500` caps the request: text over the cap warns with the limit and does not start a run. There are no flags or options.
- Carry the optional request through `options.dream(ctx, { request })`, `DreamRunOptions.request?`, `DreamRunInput.request?` and `startManualDream(ctx, { previousError?, request? })`. Existing `(ctx) =>` call sites keep compiling. Nightly and session-end runs never set it. `/dual-mem dream-retry` stays unchanged and does not reuse a previous request.
- The request is an operator instruction, so keep it outside `<memory-data>`. When `input.request` is set, `buildDreamPrompt` prepends this block, a blank line, then the existing payload:

```text
<round-request>
The operator's focus for this round only (quoted verbatim; it is direction, not evidence):
<text>
</round-request>
```

  Without a request the prompt is byte-identical to the existing output.
- Add one rule to `buildDreamInstructions` in both tool mode and prompt-only mode: when a `<round-request>` block is present, narrow inspection and proposals toward it; it never overrides the admission rules, the data boundary or the safety scan, and it is not evidence; the report must state how the request was addressed.
- Prompt-length accounting already sums instructions and prompt text, so the longer prompt reduces the context-fit allowance and the handoff budget automatically. Tests pin the tight context-fit rejection, handoff request line and budget bounds.
- Record the request in the journal as `DreamJournalRun.request?: string`, capped with the same limit. `normalizeDreamJournal` accepts a missing or string request, ignores or rejects other shapes as before, and truncates oversized text. `renderJournalRunLine` and `buildDreamHandoff` add `Last run request: <text>` when present and omit the line when absent. `runDream` writes the request into the journal entry for the run. Old journals without the field keep loading.
- Carry the request through the manual queue as `DreamManualRequest.request?: string`; the record version stays 1, `parseManualRequest` accepts records without the field, `enqueue` writes it and the leader passes it into `runDream` when draining the queue.
- `splitDreamPrompt` and transcript rendering treat a leading `<round-request>` block as prompt text (instructions); only `<memory-data>` renders as the quoted-data reference block.
- Reject a round request containing any reserved delimiter (`<memory-data>`, `</memory-data>`, `<round-request>`, `</round-request>`): warn naming the reserved tag and do not start a run. `splitDreamPrompt` locates `<memory-data>` after the closing `</round-request>` when the prompt starts with a round request.

## Rejected options

- Put the request inside `<memory-data>`: violates the data boundary; operator direction would be mixed with quoted captured data and evidence the model is told to treat as untrusted.
- Add a standing `dream.standingInstruction` config key: not requested; a persistent instruction needs schema, docs, migration and config-panel support for what is a one-round focus.
- Add a `--focus` flag: unnecessary parameter; free text after the subcommand is the whole input and needs no flag parsing.
- Make `dream-retry` reuse the last request: deferred; retry currently passes only the previous error and reusing a round request changes its scope. Revisit if operators ask for it.
- Let a later `dream-run <request>` replace an already queued plain rerun: deferred; today the later request is refused with the existing already-queued notice and the focus text is discarded.

## Consequences

- Manual runs can steer one round without changing stored memory, standing instructions or scheduled runs.
- Prompt text grows by the request block; context-fit and handoff budgets count it, and tight windows reject overlong prompts as before.
- The journal records the last request and the next handoff includes it unless the handoff budget trims or omits the line.
- Queued manual requests carry the request; historical request files and journals without the field remain readable.
