# Changelog

All notable changes to pi-dual-mem are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions use semantic versioning. The package is at `0.1.0` in development; there is no tagged release yet, so everything below is under Unreleased and describes what the current source already ships.

## [Unreleased]

### Added

- **Memory libraries** — profile, global, self domain and shared domain stores, each a directory of Markdown entries with frontmatter (ADR-0068, ADR-0070).
- **Profile as one persona document** — one `user-persona` entry per user library, injected in full up to 2,000 characters, written in the user's language from the assistant's first-person perspective, with five fixed sections and eager admission of person facts (ADR-0070, ADR-0071, ADR-0074).
- **Domain memory** — one automatically active self domain per project and shared domains activated by project config or detector. Built-in domains `pi-plugin`, `git`, `java` and `typescript` ship with the package; user definitions override them. `dual_mem_create_domain`, `dual_mem_update_domain` and `dual_mem_list_domains` manage definitions, and `dual_mem_move` moves entries between libraries.
- **Tools** — `dual_mem_upsert`, `dual_mem_read`, `dual_mem_list_memories`, `dual_mem_list_pending`, `dual_mem_move`, `dual_mem_delete`, `dual_mem_create_domain`, `dual_mem_update_domain` and `dual_mem_list_domains`, with teaching errors and exact-name or unique-substring addressing.
- **Prompt injection** — `dual-mem-profile`, `dual-mem-global`, `dual-mem-domains` and `dual-mem-guidance` sections with index-only injection, frozen snapshots, compaction hooks and `/dual-mem refresh`.
- **Write safety** — per-library `writePolicy` (`auto`, `confirm`, `off`), pending-write proposals, a transactional bundle backend, an interactive `/dual-mem pending` workbench with batch actions and optional rejection reasons, an append-only change log, `/dual-mem undo`, and config backups (ADR-0091, ADR-0096, ADR-0097).
- **Content admission and safety scan** — duplicate-instruction checks against user instruction files and project docs (ADR-0073, ADR-0101), admission checks on entry fields, and quarantine for refused candidates.
- **Dream cycle** — nightly and session-end schedules, manual `/dual-mem dream-run`, dream-say, retry, reset and view commands; a bounded tool loop with read-only investigation tools (`dream_list_domains`, `dream_project_context`, `dream_search_memories`, `dream_read_memory`, `dream_search_captures`, `dream_read_capture`, `dream_list_candidates`, `dream_find_duplicates`, `dream_memory_stats`, `dream_search_docs`, `dream_read_doc`) and pending-only proposal tools (`dream_propose_upsert`, `dream_propose_delete`, `dream_propose_merge`, `dream_propose_move`, `dream_propose_create_domain`, `dream_propose_update_domain`, `dream_validate_proposal`, `dream_withdraw_proposal`, `dream_finish_dream`).
- **Dream runtime on pi-durable** — one continuous durable session per project, deterministic journal handoff before each run, automatic compaction, retry with backoff, and read-only durable transcripts (ADR-0079–ADR-0082, ADR-0090).
- **Dream run coordination** — one run per project through a lease lock, pure trigger planners for manual, session-end and nightly runs, skip reasons for empty, overlapping and over-budget runs, and deterministic duplicate clusters (ADR-0083–ADR-0090, ADR-0100).
- **T0 capture** — opt-in capture of assistant text, thinking, a rolling window and tool-call metadata, with `/dual-mem captures` and confirmed clearing (ADR-0063, ADR-0064, ADR-0094).
- **Retrieval** — lexical `/dual-mem search`, optional semantic retrieval through an external provider command, and opt-in automatic recall with bounded output (ADR-0052, ADR-0077, ADR-0078, ADR-0079, ADR-0088).
- **Diagnostics and configuration** — `/dual-mem status`, `doctor`, `audit`, `show`, `log`, `feedback`, `quarantine`, `refresh`, `memory`, `config` and `config-fill`; a JSON Schema for user and project configuration with default filling and per-key fallbacks on invalid values.
- **Status widget and panels** — memory status line, editor-slot memory panel, pending review workbench and a grouped configuration panel.
- **Shipped skills** — `pi-dual-mem`, `pi-dual-mem-cleanup`, `pi-dual-mem-domain-detector` and `pi-dual-mem-domain-routing`.
- **Evaluations and scripts** — deterministic curation, semantic and replay evaluations, injection budget evaluation, migration and probe scripts, plus repository checks for English-only sources, documentation links and removed command names.
- **Documentation** — new English and Chinese usage guides, rewritten READMEs with corrected install, dependency, ADR and directory facts, and this changelog.

### Changed

- Runtime dependency on `@earendil-works/pi-durable` `1.10.0` drives the dream runtime; the legacy non-durable executor and provider were removed and the runtime now fails closed with an actionable error when durable sessions cannot be opened (ADR-0090).
- Pending decisions moved into canonical v2 review records with immutable decision audit, including whole-bundle confirmation and withdrawal; legacy provisional candidates and bundles migrate once on first read (ADR-0091, ADR-0097).
- Capture configuration is a strictly nested `capture` object; older flat `capture.*` keys are ignored rather than silently reinterpreted.
- Profile write policy defaults to `confirm`; global and domain writes default to `auto`.
- Dream no longer accepts a legacy JSON-only finish once proposal bundles have been staged (ADR-0096).

### Fixed

- Stored decisions can no longer be overwritten by stale updates (`E_STALE`); bundle confirmation preflight failures roll back instead of partial application.
- Concurrent `pi-durable` commits are serialized per runtime so transcript sequence numbers stay strictly increasing.
- Refused safety-scan candidates no longer count as pending, and bundle signatures include the content digest so changed proposals cannot collide with old records.
- T0 capture records are no longer selected by single-entry id order when several share a millisecond timestamp.
- `/dual-mem dream-reset` now acquires the per-project dream lock instead of requiring the coordinator leader lease, so another idle session holding the coordinator no longer blocks a reset (ADR-0116).

[Unreleased]: https://github.com/mystery4f/pi-dual-mem
