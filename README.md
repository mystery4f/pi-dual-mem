# pi-dual-mem

English | [简体中文](README.zh-CN.md)

`pi-dual-mem` is a Pi extension for long-term memory with three layers: a profile library for the person chatting with the model, a global library for universal facts, and domain libraries for project-specific and shared knowledge. Entries are plain Markdown files; the extension injects a compact index, reads bodies on demand, and keeps provenance, usage counters, change history, and optional dream-cycle candidates beside the canonical entries.

## Documentation index

The language column tells you which file is the current source of truth. Chinese-only documents are linked directly from the Chinese README where possible.

| Document | Language | What it covers |
| --- | --- | --- |
| [`docs/scope-v3.md`](docs/scope-v3.md) | Chinese | Current v3 scope: domain memory, storage rules, acceptance lines, and delivery slices. |
| [`docs/tools-v1.md`](docs/tools-v1.md) | Chinese | Tool contracts for `dual_mem_*`, write behavior, cards, and entry format. |
| [`docs/persistence-architecture.md`](docs/persistence-architecture.md) | English | Every file and directory the plugin reads or writes, including config, entries, sidecars, session state, captures, and dream data. Also available in [简体中文](docs/persistence-architecture.zh-CN.md). |
| [`GLOSSARY.md`](GLOSSARY.md) | Chinese | Domain terms used by the design documents. |
| [`docs/adr/`](docs/adr/) | English | Architecture decision records, ADR-0001 through ADR-0070. |
| [`docs/plan-multi-repo-projects.md`](docs/plan-multi-repo-projects.md) | Chinese | Multi-remote and multi-repository project identity (ADR-0021). |
| [`docs/eval-curation.md`](docs/eval-curation.md) | Chinese | Deterministic curation evaluation, holdout, and replay fixtures. |
| [`docs/eval-replay.md`](docs/eval-replay.md) | English | Replay memory-effects evaluation, frozen snapshots, task fixtures, and report isolation. |
| [`docs/semantic-search.md`](docs/semantic-search.md) | English | Optional semantic retrieval provider and ranking behavior. |
| [`docs/eval-semantic.md`](docs/eval-semantic.md) | English | Semantic-retrieval holdout evaluation and its limits. |
| [`docs/handoff-2026-12-17.md`](docs/handoff-2026-12-17.md) | English | Handoff notes for the dream-cycle and UI follow-up session. |
| [`docs/review-v1.md`](docs/review-v1.md) | Chinese | Client-side design review. |
| [`docs/review-response.md`](docs/review-response.md) | Chinese | Response and disposition of the v1 review. |
| [`docs/agents/`](docs/agents/) | English | Repo conventions for domain docs, the GitHub issue tracker, and triage labels. |
| [`docs/scope-v1.md`](docs/scope-v1.md), [`docs/scope-v1.1.md`](docs/scope-v1.1.md), [`docs/scope-v1.2.md`](docs/scope-v1.2.md), [`docs/scope-v2.md`](docs/scope-v2.md) | Chinese | Historical scope documents; use v3 for current behavior. |

## What it provides

- **Profile library**: who the user is and how to talk to and work with the user (identity and background, language and reading constraints, personality, thinking style, communication style, strengths and weak spots, general collaboration preferences), admitted eagerly on first appearance for person facts only; operational rules naming tools, commands, paths or workflows never enter profile (ADR-0068, ADR-0074). The library holds ONE persona document entry named `user-persona` (ADR-0070) with five evidence-based sections (core positioning, thinking and working style, communication style, strengths/blind spots, agent collaboration guide) written from the assistant's first-person perspective describing the user ("my user is ...", "he ..."), never in the user's own voice ("I am ..."), in the user's language. The injected section carries `path: <data-dir-relative profile document path>` as its first line and the full document body every turn (capped at 2,000 characters, ADR-0072); read and edit the persona document with ordinary file tools, while other memory entries stay behind `dual_mem_*` tools. Direct profile upserts must use that name (other names are refused); document writes from the live session or a dream bundle apply directly without pending review unless `writePolicy.profile` is `off`; delete and move stay allowed.
- **Global library**: facts that hold in every project and on every machine.
- **Self domain**: one automatically active library per project.
- **Shared domains**: named libraries such as `pi-plugin` (generic pi extension and plugin development only: extension API, tool and card rendering, settings keys and package layout gotchas; never facts about one specific plugin's product), `git` (git workflows and repository conventions: branching, commit and PR hygiene, release practices), `java` (Java code conventions, build tools and pitfalls in Java projects), and `typescript` (TypeScript code conventions, patterns and pitfalls in TypeScript projects), activated explicitly or by built-in detectors. Built-in domains show these descriptions in the Active domains index; a user definition of the same name replaces one.
- **Index-only injection**: only entry names, descriptions, categories, and usage metadata enter the prompt; full bodies are read on demand, except the profile persona document whose body is injected in full every turn.
- **Write safety**: a configurable `writePolicy` (`auto`, `confirm`, or `off`), pending-write review with optional rejection reasons, config backups, change logs, and undo.
- **Trust and audit state**: provenance labels, injection/read/list counters, and quarantined unsafe proposals.
- **Optional retrieval and dreaming**: local semantic search through an external provider command, and a dream cycle where the configured model investigates with read-only `dream_*` tools, curates existing memory (merge duplicates, rewrite, delete), and stages pending-only proposal bundles (`dream_propose_*`, `dream_validate_proposal`, `dream_withdraw_proposal`, `dream_finish_dream`) without writing memory or config directly; legacy strict candidate JSON remains supported. Optional nightly and session-end scheduling runs the same cycle in the project coordinator's leader session while a session is open; follower sessions queue one coalesced manual request or wait for the leader. Recent user and policy rejections (sanitized metadata only, never rejected full bodies) are injected into dream prompts and `dream_list_candidates` so later proposals avoid repeating them. The most recent rejection reasons also enter the dream prompt as a `<rejection-feedback>` data block (at most 10 items, 1,200 characters).
- **Opt-in recall (default off)**: when enabled in user config, each user prompt can append a bounded read-only block of current-project pending review proposals; matched confirmed entries are included only when `recall.auto.maxConfirmed` is set above 0 (default 0), because the resident index already carries confirmed entries. When recall fires, the session transcript also shows a TUI-only recall card entry (never sent to the model); it writes no memory files and leaves the system prompt unchanged.

## Install

Install the package through Pi's package manager:

```bash
pi install git:github.com/mystery4f/pi-dual-mem
```

If the npm package is published in your registry, `pi install npm:pi-dual-mem` is the equivalent npm source. The package declares its extension and skill directories in `package.json` under `pi.extensions` and `pi.skills`.

Requirements: Node.js `>=22.19.0` and the Pi versions declared in `peerDependencies` (`@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` `^1.9.0`). There are no runtime dependencies beyond the peer packages.

## Commands and tools

The extension registers the `dual_mem_*` tools (`dual_mem_upsert`, `dual_mem_read`, `dual_mem_list_memories`, `dual_mem_list_pending`, `dual_mem_move`, `dual_mem_delete`, `dual_mem_create_domain`, `dual_mem_update_domain`, and `dual_mem_list_domains`; `dual_mem_list_pending` returns pending review proposals read-only with their full operations and never approves them) and the `/dual-mem` command. Common subcommands include `status`, `show`, `audit`, `doctor`, `search`, `log`, `undo`, `domains`, `pending`, `memory`, `domain new`, `config`, `config-fill`, `dream-run`, `dream-retry`, `dream-reset`, `dream-view`, `feedback`, `quarantine`, and `refresh`. `/dual-mem memory` opens an editor-slot panel with one tab page per loaded library (profile, global, active shared domains, self; the tab bar shows every library's entry count): Tab/Shift+Tab, ←/→ or a click switches tabs, ↑/↓ or j/k moves within the active tab, Enter opens an entry's metadata and body, d then y confirms deletion in-panel (ignoring `writePolicy`, like `/dual-mem undo`), and the panel refreshes the mounted snapshot. `/dual-mem config` opens an interactive editor-slot panel for the global user config (group tabs with All first, Tab to switch groups, draft edits, inline validation, explicit save with a `.bak` backup); `/dual-mem config-fill` remains the non-interactive default filler. `/dual-mem doctor` runs a read-only health check over config/schema/model warnings, entry and sidecar integrity, change log, pending reviews/journals/bundles, dream coordinator/schedule/checkpoint state, and capture readability/backlog, printing bounded OK/WARN/FAIL findings with affected paths and next-step commands; it never mutates files or calls a model/provider. `/dual-mem search <query...>` runs the same read-only lexical search as `dual_mem_list_memories` over the profile library, the global library, the session's active shared domains and the current project's self domain, printing the top 5 ranked hits with matched fields and a bounded snippet; it writes nothing (no files, directories, config, usage, debug logs, migrations or locks), calls no model or semantic provider, and fails closed with an actionable error when the data directory is missing or unreadable. `/dual-mem captures` shows a read-only, bounded view of the current project's active/archive capture counts, configured window, outside-window backlog and latest 20 active records with redacted summaries; it writes nothing even when debug is enabled, calls no model/provider, and fails closed with an actionable error when data is missing, corrupt or unreadable. `/dual-mem captures clear [archive]` deletes only validated active capture JSON records (also archived ones with the explicit `archive` flag) after interactive confirmation; noninteractive, cancelled, busy-lock or invalid-path runs delete nothing, the project dream lock is held while clearing, and skipped non-JSON/invalid/other-project/symlinked files are reported while other files and memory stores are preserved. `/dual-mem pending` opens the vertical card review workbench (ReviewItem v2): one card per transactional bundle and one-operation cards for legacy singleton pending writes, with first-screen domain/target/action/diff/evidence/risk hierarchy, expandable full details, whole-bundle confirm/reject only, optional rejection reason codes and notes, state badges for stale/invalid/quarantine/conflict/rollback outcomes, live refresh while open, 60/80/120-column width degradation, pi theme semantic colors with text+color dual encoding, and keyboard/mouse scrolling.

Dream runs use an internal `dream_*` tool extension: read-only investigation tools (`dream_list_domains`, `dream_project_context`, `dream_search_memories`, `dream_read_memory`, `dream_search_captures`, `dream_read_capture`, `dream_list_candidates`, `dream_find_duplicates`, `dream_memory_stats`, `dream_search_docs`, `dream_read_doc`) plus pending-only proposal tools (`dream_propose_upsert`, `dream_propose_delete`, `dream_propose_merge`, `dream_propose_move`, `dream_propose_create_domain`, `dream_propose_update_domain`, `dream_validate_proposal`, `dream_withdraw_proposal`, `dream_finish_dream`). Dream runs pass the static curation, admission and output rules as the model's system-prompt instructions, while each user message is a compact `<memory-data>` payload with the run summary, deterministic findings (including near-duplicates), defined shared domains, scan-window captures, provisional candidates, recent rejections, and a one-line-per-entry memory library index without entry bodies; full capture history and entry bodies are read through the read-only `dream_*` tools. New-entry upserts must pass the new-session memory admission test (timeless rule or fact; no dates, session narration or note-taking labels in stored fields; provenance only in `reason`; logs and notes belong in llm-wiki), and the deterministic admission gate refuses violating proposals with `E_INVALID` before staging while existing pending bundles stay confirmable. Related operations form one transactional bundle; `dream_finish_dream` records the report and writes only pending bundles, and user confirmation remains the only apply path. `dream_withdraw_proposal` drops one staged bundle before finish or withdraws a persisted pending bundle from an earlier round as `withdrawn` (whole-bundle, distinct from user rejection and policy refusal, never fed to rejection fingerprints). A fact already documented in repository docs, user instruction files (`<agentDir>/AGENTS.md`, its parent `AGENTS.md` and `<agentDir>/context/**/*.md`) or the LLM wiki must not be created as memory: dream staging, validation and finish and direct upserts refuse documented duplicates with the matching path and line, while existing pending bundles stay confirmable; `dream_search_docs` / `dream_read_doc` read project docs and user instruction files (never skills), and dream cannot read LLM wiki content while tool captures expose only name, outcome and path (ADR-0073).

`/dual-mem dream-run` accepts optional trailing text as a one-shot round request (everything after the subcommand joined with spaces and trimmed, at most 500 characters). Whitespace-only text behaves as no request; over-cap text warns with the limit and does not start a run. A request is operator direction for that round only, prepended as a `<round-request>` block outside `<memory-data>` (never evidence, and never an override of admission rules, the data boundary or the safety scan), and the report states how it was addressed. The request travels through queued manual reruns and is stored in the durable journal; the handoff for a newly created project conversation includes `Last run request: <text>` when present. `/dual-mem dream-retry` does not reuse a request.

`/dual-mem dream-say <text...>` appends a message to the running dream round for the current project (same 500-character cap and reserved-tag rejection as `dream-run`; whitespace-only shows the usage line). If a dream run is live in this session it submits the text as a mid-run `<round-request>` steer; if no live run exists here but the project state names another session with a fresh heartbeat it only notifies and submits nothing; otherwise it starts a manual round exactly like `dream-run <text>` (including the follower queue). Placed steers are recorded in the journal (`Last run steers: <n>`); a steer that arrives too late is stored as `pendingRequest` and consumed by the next round.

The durable dream runtime retries provider-stage failures and validation-stage model output errors (invalid legacy JSON or malformed responses) up to three attempts total with abortable 1-second and 3-second backoff delays, reusing the same durable conversation while resetting per-run dream tool state before each retry; only the final failure writes failure logs, reports and progress. Context-window, cancellation, lock and ownership errors are not retried. `/dual-mem dream-retry` reuses the manual run queue and coordinator path and starts only when the current project's journal records a failed last run, passing its previous error; otherwise it directs the user to `/dual-mem dream-run`.


`/dual-mem feedback [n]` reads the newest cross-project work-mode feedback records (default 10, integer 1-50; invalid arguments show usage) that completed dream runs appended from `workModeComplaints`, listing timestamp, project, model and each complaint and ending with the ledger path `<dataDir>/feedback/work-mode.jsonl`; an empty ledger reports the path, malformed lines are skipped, and the command is read-only.
Dream conversations are continuous per project: each run appends to the project's single pi-durable conversation (including tool calls and results), with pi-durable automatic compaction enabled using its defaults (`enabled: true`, `reserveTokens: 16384`, `keepRecentTokens: 20000`, `backgroundTokens: 32768`) and the current dream model. The bounded journal handoff is injected only when a new conversation is created for a project that already has a journal; existing conversations never reset or receive the handoff again. `/dual-mem dream-reset` clears the current project's conversation to a clean context without handoff and closes the runtime; it refuses with a notice while a dream run is active or coordinated by another session, reports when no conversation exists yet, and shows usage without resetting when unexpected arguments are passed.

See [`docs/tools-v1.md`](docs/tools-v1.md) for the `dual_mem_*` tool contract and [`docs/persistence-architecture.md`](docs/persistence-architecture.md) for the `dream_*` tools and the exact files each command and tool touches.

## Development

```bash
npm install
npm run check          # TypeScript
npm run lint           # Biome
npm run check:english  # English-only source/skill/script checks
npm run check:docs     # Documentation link checks
npm run check:commands # Removed command citation checks
npm test               # Unit and integration tests
npm run verify         # The full gate used by the pre-commit hook and CI
```

Optional probes and evaluations:

```bash
npm run probe:load
npm run probe:wire
npm run probe:scan
npm run eval:curation
npm run eval:semantic
npm run eval:replay
npm run eval:injection
```

## Repository layout

| Path | Purpose |
| --- | --- |
| `src/` | Extension entry point, tools, commands, storage, curation, and dream pipeline. |
| `skills/` | Pi skills shipped with the package. |
| `scripts/` | Probes, evaluation harnesses, migration helpers, and repository checks. |
| `docs/` | Scope, contracts, ADRs, evaluations, reviews, and handoffs. |
| `eval/` | Deterministic evaluation fixtures and replay data. |
| `tests/` | Unit and integration tests. |
| `pi-dual-mem.schema.json` | JSON Schema for user and project configuration. |

## License

MIT. See [`LICENSE`](LICENSE).
