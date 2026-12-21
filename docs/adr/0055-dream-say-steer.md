# ADR-0055 — `dream-say` steers the running dream round

## Background

ADR-0052 added `/dual-mem dream-run <request>`: the text becomes the round request of a new dream round, and when a dream is already running the request is queued for the round after it. It never reaches the round that is running. The operator's intent — append a message to the dream while it is dreaming — therefore has no command.

The durable dream runtime submits the whole dream prompt as one input to the project's durable conversation and waits for the answer (`conversation.submit({ type: "input", content: prompt }, context)`, `src/dream-durable.ts`). Between tool batches the conversation reaches a `postTools` boundary and the model is called again. pi-durable 1.10.0 accepts `whenBusy: "steer"` on an input submission: while a run is busy the input is placed at the next boundary, so the model sees it on its next turn; `whenIdle: "reject"` makes an idle conversation refuse the input with `ConversationIdle` instead of starting a run. The default `steeringMode` is `"one-at-a-time"`: one queued steer per boundary.

## Decision

- Add `/dual-mem dream-say <text...>`: everything after the subcommand joined with single spaces and trimmed; whitespace-only text shows the usage; the same `DREAM_ROUND_REQUEST_MAX_CHARS = 500` cap and the same reserved-delimiter rejection as `dream-run` apply, with the same notices and no run. No flags. Completion entry `dream-say`: "Append a message to the running dream; start a round with it when none is running".
- A dream running in this session: the command calls the runtime's steer function with the text. The runtime wraps it in the existing `<round-request>` block (one shared helper builds the block for `buildDreamPrompt` and for steers) and submits `{ type: "input", content, whenBusy: "steer", whenIdle: "reject" }` to the live conversation of the current run. The command replies that the message was appended to the running round.
- No dream running in this session (no active run, or the active state record's heartbeat is stale): behave exactly as `dream-run <text>` through `startManualDream(ctx, { request })`, including its queue path when this session is not the leader. A steer refused with `ConversationIdle` because the round ended between the check and the submit takes the same path.
- A dream running in another session (fresh active record for the project that is not ours): notify only — the dream runs in session `<id>`; run `/dual-mem dream-say` there, or `dream-run` to queue a round. Nothing is submitted or queued: the harness is single-writer and the leader session owns the conversation.
- Instruction rule in `buildDreamInstructions` (both modes), replacing the ADR-0052 wording: a `<round-request>` block is the operator's focus for this round only whether it precedes `<memory-data>` or arrives as a later user message mid-run; narrow inspection and proposals toward it, never treat it as evidence, never let it override the data boundary, admission rules or safety scan; a mid-run request does not end the round — continue the cycle and still finish with the single JSON object; the report states how each request was addressed.
- Steers that did not land: after the answer settles, the runtime reports every steer admitted during the run with `placed: true|false` on `DreamExecutorResult`. `runDream` records the placed ones as `DreamJournalRun.steers?: readonly string[]` (each capped like the request) and writes the unplaced text to `DreamJournalEntry.pendingRequest?: string` (several are joined with a newline and capped). The end-of-run notice says how many were carried.
- Next round: `runDream` uses `input.request ?? journal.pendingRequest` as the round request and clears `pendingRequest` when it was consumed. A manual request therefore wins over a carried one, and the carried one waits for a round without a manual request. `normalizeDreamJournal` accepts both new fields missing, string or string array, truncates oversized text and rejects other shapes as before; `renderJournalRunLine` adds `Last run steers: <n>` when present and the handoff adds `Pending request: <text>` while one is waiting. Journals without the fields keep loading.
- `dream-run` is unchanged, including its refusal to replace a queued plain rerun (the ADR-0052 deferred item): `dream-say` covers the running round, `dream-run` keeps queueing rounds.
- Transcript: the steer lands as the default `pi.user` entry; `dream-view` shows it as prompt text wrapped in `<round-request>`, never as the quoted-data block.

## Rejected options

- Teach `dream-run` to steer when a dream is running: one command would mean "start a round" or "insert into this round" depending on timing; the operator asked that `dream-run` keep its meaning.
- `whenBusy: "followUp"`: the model sees it only after the answer, which is the next round — the same as `dream-run`'s queue under a misleading name.
- Cross-process steer into the durable conversation from another pi session: the harness is single-writer; the leader owns the conversation.
- Queue a cross-session `dream-say` as the next round's request silently: the command would not do what its name says; the notice names the session instead.
- Drop a late steer: the operator typed it on purpose; carrying it costs one journal field.
- Custom transcript entry kind for steers: deferred; the `<round-request>` wrapper already identifies the message.
- `steeringMode: "all"` so several queued steers land at one boundary: deferred; one-at-a-time is adequate until multi-note rounds are common.

## Consequences

- From the leader session a steer reaches the model within one tool batch. A round that never calls tools has no boundary: every steer to such a round is carried to the next round.
- Context grows by at most the steer cap per landed steer; the context-fit check guards the initial prompt only and compaction stays disabled, as before.
- The journal carries two new optional fields; old journals load unchanged.
- Tests pin command parsing and completion, the steer submission shape, the idle fallback, the cross-session notice, the late-steer carry into the next round's request, journal round-trip and handoff lines, the reworded instruction rule in both modes, and the byte-identical `dream-run` prompt.
