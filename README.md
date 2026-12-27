# pi-dual-mem

English | [简体中文](README.zh-CN.md)

`pi-dual-mem` is a Pi extension for long-term memory. It keeps a profile library for the person chatting with the model, a global library for universal facts, and domain libraries for project-specific and shared knowledge. Every entry is a plain Markdown file; the extension injects a compact index into the prompt, reads bodies on demand, and keeps provenance, usage counters, change history and optional dream-cycle proposals beside the canonical entries.

## Quick start

Install the package through Pi's package manager:

```bash
pi install git:github.com/mystery4f/pi-dual-mem
```

If the npm package is published in your registry, `pi install npm:pi-dual-mem` is the equivalent npm source. The package declares its extension and skill directories in `package.json` under `pi.extensions` and `pi.skills`.

Requirements: Node.js `>=22.19.0`, Pi `^1.9.0` (`@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui`, listed in `peerDependencies`), and one runtime dependency, `@earendil-works/pi-durable` `1.10.0`, which the dream runtime uses.

After installing, start a new Pi session and run:

```text
/dual-mem status     paths, libraries, entry counts and buffers
/dual-mem doctor     read-only health check
```

To change settings, open the interactive config panel with `/dual-mem config`, or materialize every default in the config file with `/dual-mem config-fill`. The global config lives at `<agentDir>/pi-dual-mem.json` (usually `~/.pi/agent/pi-dual-mem.json`). Memory data defaults to `<agentDir>/dual-mem/`.

See [`docs/usage.md`](docs/usage.md) for the step-by-step guide and [`CHANGELOG.md`](CHANGELOG.md) for the change history.

## Memory libraries

| Library | What belongs there | Where it lives |
| --- | --- | --- |
| Profile | Who the user is and how the user wants to be talked to and worked with. One persona document named `user-persona`, injected in full every turn (capped at 2,000 characters). | `dual-mem/profile/entries/` |
| Global | Personal preferences and standards that hold in every project and on every machine. | `dual-mem/global/entries/` |
| Self domain | Facts true only for the current project. Active automatically. | `dual-mem/domains/self/<project key>/entries/` |
| Shared domains | Cross-project knowledge such as `pi-plugin`, `git`, `java`, `typescript`. Defined by name, activated per project, writable by name. | `dual-mem/domains/shared/<domain>/entries/` |

Every entry carries `name`, `type` (`preference`, `architecture`, `decision`, `convention`, `gotcha`, `workflow`), `description`, `created` and `modified`, plus a body of at most 4,000 characters.

## What it provides

- **Profile library** — one evidence-based persona document written in the user's language, from the assistant's first-person perspective. Person facts are admitted eagerly on first appearance; operational rules naming tools, commands or paths never enter profile (ADR-0068, ADR-0070, ADR-0074).
- **Global and domain libraries** — a global store plus one automatically active self domain per project and explicitly or automatically activated shared domains. Built-in domains (`pi-plugin`, `git`, `java`, `typescript`) ship with the plugin; a user definition of the same name replaces the built-in one.
- **Index-only injection** — only entry names, descriptions, categories and usage metadata enter the prompt, except the complete profile persona document. Written entries reach the model at the next session, compaction, or `/dual-mem refresh`.
- **Write safety** — a configurable `writePolicy` (`auto`, `confirm`, `off`) per library, pending-write proposals, an interactive review workbench, change log, undo and config backups.
- **Pending review** — `/dual-mem pending` shows one card per transactional bundle (or one card per legacy single operation) and persists decisions with optional rejection reasons; pending items older than `pending.expireDays` days (default 7) read as withdrawn by the system with no rejection feedback, and the status bar and panel title show the oldest pending age.
- **Dream cycle (optional)** — a configured model investigates the project with read-only `dream_*` tools and stages pending-only proposal bundles; it never writes memory directly. Runs manually (`/dual-mem dream-run`) or on nightly / session-end schedules. Requires `dream.model`.
- **Capture and optional retrieval** — opt-in T0 capture records conversation facts for the dream scan; optional semantic search delegates ranking to an external provider command; opt-in recall appends a bounded read-only block to each user prompt.
- **Diagnostics** — `/dual-mem status`, `doctor`, `audit`, `search`, `captures`, `feedback`, `quarantine` and `log` are read-only apart from the explicit reset and clear commands.

## Commands and tools

The extension registers the `dual_mem_*` tools (`dual_mem_upsert`, `dual_mem_read`, `dual_mem_list_memories`, `dual_mem_list_pending`, `dual_mem_move`, `dual_mem_delete`, `dual_mem_create_domain`, `dual_mem_update_domain`, `dual_mem_list_domains`) and the `/dual-mem` command.

Common `/dual-mem` subcommands:

| Subcommand | Purpose |
| --- | --- |
| `status [reset]` | Paths, entry counts, limits, pending summary and usage counters. `reset` clears usage sidecars. |
| `show [all\|profile\|global\|self\|<domain>]` | Print the injected prompt sections as the model receives them. |
| `memory` | Editor-slot panel that browses and deletes entries per library. |
| `pending` | Review workbench for pending proposals and dream bundles. |
| `search <query...>` | Read-only lexical search over active libraries (top 5 ranked hits). |
| `domains`, `domain new/update <name> <description>` | Manage shared domain definitions. |
| `config`, `config-fill` | Interactive config panel and non-interactive default filler. |
| `log [n]`, `undo`, `refresh`, `audit` | History, undo, snapshot refresh and read-only audit. |
| `doctor` | Read-only health check with paths and next steps. |
| `captures [clear [archive]]` | View T0 capture status; clear captured records after confirmation. |
| `dream-run [request...]`, `dream-say`, `dream-retry`, `dream-reset`, `dream-view` | Run and inspect dream rounds. |
| `feedback [n]`, `quarantine [list\|show\|delete] [id]` | Work-mode feedback ledger and quarantined candidates. |

The complete command and tool reference is in [`docs/usage.md`](docs/usage.md). The `dual_mem_*` tool contract is in [`docs/tools-v1.md`](docs/tools-v1.md); every file touched by commands, tools and the `dream_*` tools is in [`docs/persistence-architecture.md`](docs/persistence-architecture.md).

## Configuration

Settings live in `<agentDir>/pi-dual-mem.json`; a project may set only `domains.active` and `writePolicy` in `<project>/.pi/pi-dual-mem.json`. Every key, default and meaning is in [`pi-dual-mem.schema.json`](pi-dual-mem.schema.json), which the config file's `$schema` points at.

| Group | Keys | Defaults and notes |
| --- | --- | --- |
| Storage | `dataDir` | `<agentDir>/dual-mem` |
| Limits | `limits.index`, `limits.injection`, `limits.entryBody`, `limits.description` | 12000, 30000, 4000, 200 characters |
| Write policy | `writePolicy.global`, `writePolicy.domain`, `writePolicy.profile` | `auto`, `auto`, `confirm` — `auto` writes, `confirm` returns a pending id, `off` refuses |
| Domains | `domains.definitions`, `domains.detectors`, `domains.defaults`, `domains.active` | empty definitions/defaults; active lists which shared domains load |
| Curation | `curate.heuristics`, `curate.maxPending` | `true`, `5` |
| Pending | `pending.expireDays` | `7` — pending items past this age read as withdrawn by the system without rejection feedback |
| Capture | `capture.assistant`, `capture.thinking`, `capture.window`, `capture.toolCalls.*` | all off, window `120` |
| Dream | `dream.model`, `dream.nightly.*`, `dream.sessionEnd.*`, `dream.candidateSummaryWindow` | model `null`, schedules off, window `120` |
| Retrieval | `semantic.provider`, `recall.auto.*` | provider `null`; recall off |
| Debug | `debug.enabled`, `debug.path` | disabled; `<dataDir>/debug.log` |
| Project identity | `project.key`, `project.aliases` | derived from git remote when unset |

Invalid values never crash the plugin: startup warns per key and falls back to the default.

## Documentation index

| Document | Language | What it covers |
| --- | --- | --- |
| [`docs/usage.md`](docs/usage.md) / [`docs/usage.zh-CN.md`](docs/usage.zh-CN.md) | English / 中文 | User guide: install, daily workflow, command and tool reference, settings and troubleshooting. |
| [`CHANGELOG.md`](CHANGELOG.md) | English | Change history. |
| [`docs/scope-v3.md`](docs/scope-v3.md) | 中文 | Current v3 scope: domain memory, storage rules, acceptance lines, and delivery slices. |
| [`docs/tools-v1.md`](docs/tools-v1.md) | 中文 | Tool contracts for `dual_mem_*`, write behavior, cards, and entry format. |
| [`docs/persistence-architecture.md`](docs/persistence-architecture.md) | English | Every file and directory the plugin reads or writes. Also [`zh-CN`](docs/persistence-architecture.zh-CN.md). |
| [`GLOSSARY.md`](GLOSSARY.md) | 中文 | Domain terms used by the design documents. |
| [`docs/adr/`](docs/adr/) | English | Architecture decision records, ADR-0001 through ADR-0106. |
| [`docs/plan-multi-repo-projects.md`](docs/plan-multi-repo-projects.md) | 中文 | Multi-remote and multi-repository project identity (ADR-0021). |
| [`docs/eval-curation.md`](docs/eval-curation.md) | 中文 | Deterministic curation evaluation, holdout, and replay fixtures. |
| [`docs/eval-replay.md`](docs/eval-replay.md) | English | Replay memory-effects evaluation, frozen snapshots, task fixtures, and report isolation. |
| [`docs/semantic-search.md`](docs/semantic-search.md) | English | Optional semantic retrieval provider and ranking behavior. |
| [`docs/eval-semantic.md`](docs/eval-semantic.md) | English | Semantic-retrieval holdout evaluation and its limits. |
| [`docs/handoff-2026-12-17.md`](docs/handoff-2026-12-17.md) | English | Handoff notes for the dream-cycle and UI follow-up session. |
| [`docs/review-v1.md`](docs/review-v1.md) | 中文 | Client-side design review. |
| [`docs/review-response.md`](docs/review-response.md) | 中文 | Response and disposition of the v1 review. |
| [`docs/agents/`](docs/agents/) | English | Repo conventions for domain docs, the GitHub issue tracker, and triage labels. |
| [`docs/scope-v1.md`](docs/scope-v1.md), [`docs/scope-v1.1.md`](docs/scope-v1.1.md), [`docs/scope-v1.2.md`](docs/scope-v1.2.md), [`docs/scope-v2.md`](docs/scope-v2.md) | 中文 | Historical scope documents; use v3 for current behavior. |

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
| `docs/` | Scope, contracts, usage guide, ADRs, evaluations, reviews, and handoffs. |
| `eval/` | Deterministic evaluation fixtures and replay data. |
| `test/` | Unit and integration tests. |
| `pi-dual-mem.schema.json` | JSON Schema for user and project configuration. |
| `CHANGELOG.md` | Change history. |

## License

MIT. See [`LICENSE`](LICENSE).
