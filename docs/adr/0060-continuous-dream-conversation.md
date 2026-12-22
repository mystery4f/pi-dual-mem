# ADR-0060 — Continuous dream conversation with automatic compaction and manual reset

## Background

ADR-0031 and ADR-0039 kept one pi-durable conversation per project for auditability, but every dream run reset that conversation with a bounded journal handoff and disabled automatic compaction. Each round therefore started without the previous round's tool calls and results, even though those investigations often answer the next round's questions directly. The only carry-over was a 2,000-character deterministic summary, which loses detail and forces the model to repeat read-only investigation.

pi-durable already supports automatic compaction, which keeps a long conversation inside the model context window while preserving recent turns. Resetting on every round and disabling compaction made the conversation a write-only audit log rather than working memory.

## Decision

- Make dream runs continuous per project: reuse the project's single pi-durable conversation and append each run, preserving full conversation history including tool calls and results across manual `dream-run`, nightly, session-end and queued rerun triggers.
- Enable pi-durable automatic compaction for the dream conversation using pi-durable defaults (`enabled: true`, `reserveTokens: 16384`, `keepRecentTokens: 20000`, `backgroundTokens: 32768`) and the current dream model. Do not add new config keys or settings for compaction.
- Keep the legacy bounded handoff only for a newly created conversation when the project already has a dream journal (the migration path). Existing conversations never receive a per-round reset or handoff; after a manual reset the conversation exists and is clean, so the next run appends without handoff.
- Add `/dual-mem dream-reset` as a single-token subcommand with no arguments. It aborts any stale generation and resets the current project's conversation to a clean context with no handoff, then closes the runtime cleanly. If a dream run is active or another session coordinates the project, it refuses with a clear notification instead of killing the run. If no conversation exists yet, it reports that there is nothing to reset. Unexpected arguments show the usage line and do not reset.
- Run `/dual-mem dream-reset` with the same project and model resolution as manual dream runs, and reject it while the current session has a dream run in flight or the project coordinator is held elsewhere.
- Keep the dream journal, report, audit, checkpoint, progress, steering and prompt-budget behavior otherwise unchanged.

## Rejected options

- **Keep per-round reset and handoff**: this is the behavior being replaced; it throws away tool findings and forces repeated investigation every round.
- **Separate conversations per trigger (manual, nightly, session-end)**: splits one project's dream context into disconnected histories, loses the single audit trail and duplicates runtime/document state.
- **Rely only on the 2,000-character handoff**: too lossy for multi-round curation work and still requires the model to re-read evidence that was already inspected.
- **Add configurable compaction knobs now**: no user requirement names per-trigger compaction values; pi-durable defaults plus the current dream model are sufficient, and config surface can grow later without breaking this decision.
- **Expose a `--reset` flag on `dream-run`**: resetting is a distinct operator action, not a run modifier; mixing it into `dream-run` complicates argument parsing and live-run safeguards.
- **Inject the journal handoff after a manual reset**: the operator asked for a clean conversation; a reset that immediately injects old summaries defeats that purpose. Handoff remains only on first creation of a conversation for a project that already has a journal.

## Consequences

- Consecutive dream runs share one growing conversation; prompt cost stays bounded through pi-durable automatic compaction rather than a clean reset per round.
- Existing stored conversations configured with `compaction: { enabled: false }` are reconfigured with compaction enabled before reuse; no new settings keys exist.
- `dream-view` transcripts show subsequent runs appended to the same conversation and may include pi-durable compaction records; a manual reset appears as a runtime reset divider without handoff text.
- A newly created conversation for a project with an existing journal remains the only path that injects the legacy bounded handoff.
- Manual reset requires explicit operator action, refuses while a run may be active, and does not kill an in-flight run.
- Supersedes the per-round reset behavior of ADR-0058 and the per-round journal-handoff delivery of ADR-0039; their other decisions (layered disclosure, bounded handoff construction and journal schema) remain in force.
