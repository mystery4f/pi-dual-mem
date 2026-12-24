# ADR-0092 — Dream durable execution over a conversation port

## Background

`openDurableDreamRuntime` in `src/dream-durable.ts` mixed runtime ownership with the execution protocol for one dream turn. Alongside loading the optional durable modules, opening storage and the harness, the document/commit queue, checkpoint/journal/progress stores and close handling, it carried the prompt and handoff preparation, the wait-for-answer abort race, serialized steer admission and settlement, finish-result/staged-proposal checks, and the provider/validation retry loop. That protocol could only be exercised through a real JSONL harness and model registry, so steer placement and retry exhaustion were verified indirectly by full runtime tests.

The durable runtime still has to own module loading, storage and harness opening, the document commit queue, the checkpoint/journal/progress stores and closing. The turn protocol needed a boundary that keeps those concerns in `dream-durable.ts` while allowing the execution itself to run against a narrow conversation surface.

## Decision

- Add `src/dream-durable-execution.ts` exporting `runDreamTurn(input, port, hooks)`.
- `DreamConversationPort<ConversationHandle, SubmissionHandle>` is the narrow conversation interface the turn drives: `conversation(handoff)` prepares or reopens the run conversation, `submit(conversation, draft)` admits input or a steer, `wait(conversation, submission)` awaits settlement, `status(submission)` reads the durable submission record, `abort(submission)` withdraws a queued steer, `abortConversation(conversation)` aborts the running task, and `waitForIdle(conversation)` waits for idle after a late placement. The non-runtime case is a hand-written fake port with no JSONL or harness.
- `DreamExecutionHooks` supplies the runtime-owned inputs and sinks: project key, instructions, optional context window, journal loader for the bounded handoff, the tool-state callbacks `beginDreamToolRun`, `getFinishedDreamResult` and `getStagedDreamProposalKeys`, `onProgress`, `onStage`, the live steer callback, retry delays and the abort signal. `runDreamTurn` computes the prompt-fit check and tool-result budget, calls the tool hooks, owns `waitForAnswer`, serialized steer admission and `settleSteers`, and wraps the provider/validation retry loop with the existing progress attempts and abort-aware backoff delays.
- `src/dream-durable.ts` keeps module loading, `openNodeJsonlStorage`, `Harness.open`, the runtime document token and serialized commit queue, `prepareConversation`/`resetConversation`, checkpoint/journal/progress stores, the `recordProgress` document mirror, the live steer accessor and `close`. It adapts the real `Conversation`/`Submission` surface to `DreamConversationPort` and invokes `runDreamTurn` for each executor run. `DurableDreamExecutor`, `DurableDreamCheckpointStore` and `DurableDreamJournalStore` keep their fail-closed contracts.
- Public tool names, prompt text, progress records, steer outcomes, finish-result checks, error stages, messages and retry counts stay identical.

## Rejected alternatives

- **Keep the protocol inside `openDurableDreamRuntime`**: the turn could only be tested through a durable harness, and the runtime would keep coupling module loading, stores and the execution state machine.
- **Pass the whole `Conversation` object into the execution module**: that widens the dependency to the durable package's full surface and makes a fake port a full reimplementation instead of a narrow scripted interface.
- **Move the checkpoint/journal/progress stores into the execution module**: those own runtime document writes and the commit queue, which remain part of the durable runtime; the execution module receives callbacks instead.
- **Split wait/steer/retry into separate files**: those pieces share the same per-attempt state (admitted steers, conversation handle and abort signal) and compose one turn; separate modules would expose internal steps without a stable seam.
- **Change retry classification or error text while extracting**: behavior preservation is required; the extraction moves the existing provider/validation classification and abort handling unchanged.

## Consequences

- The execution protocol is in one module with a narrow port and explicit callbacks; `dream-durable.ts` keeps only runtime ownership and adapters.
- `test/unit/dream-durable-execution.test.ts` drives `runDreamTurn` with a fake conversation port and covers placed and unplaced steers, the abort race and provider/validation retry exhaustion without JSONL or a harness.
- Existing `test/unit/dream-durable.test.ts` keeps proving the real durable runtime behavior, including tool rounds, journals, progress commits and live steer integration.
- Future execution protocol changes (steer placement rules, finish checks, retry classification) belong in `src/dream-durable-execution.ts`; runtime wiring changes stay in `src/dream-durable.ts`.

## Acceptance links

- Fake-port turn execution, placed/unplaced steers, abort race and retry exhaustion: `test/unit/dream-durable-execution.test.ts`.
- Durable runtime integration, storage, progress and steer over a real harness: `test/unit/dream-durable.test.ts`.
