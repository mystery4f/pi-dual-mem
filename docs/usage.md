# pi-dual-mem usage guide

This guide is for people who have installed pi-dual-mem and want to use it day to day: what to say to the agent, how to review proposals, how to manage domains and the dream cycle, and how to adjust settings.

## Install and verify

Install the package with Pi's package manager:

```bash
pi install git:github.com/mystery4f/pi-dual-mem
```

With an npm registry that publishes the package, `pi install npm:pi-dual-mem` works the same way. The package ships one runtime dependency, `@earendil-works/pi-durable` `1.10.0`, used by the dream runtime; Pi's installer fetches it with the package.

After installing, start a fresh Pi session and check the wiring:

```text
/dual-mem status
/dual-mem doctor
```

`status` prints the resolved data directory, the config paths, every active library with entry counts and character buffers, and the pending summary with the oldest pending age when it is older than a day. `doctor` is a read-only health check and suggests the next command for each problem it finds. The extension's own checks and tests are documented in the repository README.

Changes to configuration or prompt text take effect in a new session; `/reload` reloads extensions without injecting anything into the session.

## What the model sees

The extension registers four prompt sections:

| Section | Content |
| --- | --- |
| `dual-mem-profile` | The complete `user-persona` document of the profile library, capped at 2,000 characters, plus the library path. |
| `dual-mem-global` | The global library index: one line per entry, holding category, name and description. |
| `dual-mem-domains` | The active domains, each with its library path and index lines, including the automatically active self domain. |
| `dual-mem-guidance` | The routing and admission rules that tell the model where a fact belongs, how to read an entry body, and when to ask before writing. |

Except for the profile document, only indexes — never entry bodies — are injected. The model reads a body on demand with `dual_mem_read`.

Prompt sections are snapshots. A memory written during a session becomes visible to the model at the next session start, at context compaction, or after `/dual-mem refresh`. Use `/dual-mem show` to print the sections exactly as the model received them, or `/dual-mem show <profile\|global\|self\|<domain>>` to print one library.

## Where facts go

Four libraries exist. The subject of the fact, never the repository or session where it was learned, decides the library.

| Library | Holds | How it is addressed in tools |
| --- | --- | --- |
| Profile | Who the user is, how they want to be talked to and worked with: identity, language constraints, personality, communication style, likes and dislikes, collaboration preferences. | `scope: "profile"`, one entry named `user-persona` |
| Global | Personal coding preferences and standards that hold in every project and on every machine. | `scope: "global"` |
| Self domain | Facts that are true only for the current project. Active on every project automatically. | `scope: "domain"` with no `domain`, or `domain: "self"` |
| Shared domain | Subject knowledge that stays true in other repositories: for example `pi-plugin`, `git`, `java`, `typescript`. | `scope: "domain"`, `domain: "<name>"` |

Each entry has a category from `preference`, `architecture`, `decision`, `convention`, `gotcha`, `workflow`, a short unique `name` stated as the fact itself (not a log sentence), a one-line `description`, and a body of at most 4,000 characters. Keep the body a single timeless fact; logs, dates, narration and evidence belong in notes or the wiki, not in memory.

Admission rules the model follows:

- A fact is written only when a fresh session reading it would act correctly or avoid a pitfall. Session logs and what changed in this session are not saved.
- Person facts enter profile the first time they appear, in the user's language, as one document describing the user from the assistant's point of view.
- Operational rules naming tools, commands, file paths or step sequences belong to a shared domain or global library, never profile.
- Subject knowledge never goes to global; a repository fact never goes to a shared domain. If no active shared domain covers a fact, the model asks before creating one.

### Talking to the agent

There is no special syntax for writing memory; state the fact in ordinary language and the model decides whether and where to save it. Useful prompts:

```text
Remember that I want replies in Chinese, even when I write in English.
Save this as a project rule: the deploy branch is always main.
Which memories do you have for this project?
Move that global note into the typescript domain.
Delete the memory about the old build command.
```

When a prompt asks "what do you know", the model answers from the index lines already in its prompt, and reads a body only when needed.

## Tools

The extension registers nine tools:

| Tool | Purpose |
| --- | --- |
| `dual_mem_upsert` | Add or replace an entry by name. Parameters: `category`, `name`, optional `content` (required for a new entry; omit it on an update to keep the current body), optional `description`, `scope`, `domain`. |
| `dual_mem_read` | Read the injected index with no arguments, or the full body of one matching entry. Parameters: optional `scope`, `domain`, `name`. |
| `dual_mem_list_memories` | List entries with category, name, description, timestamps, source file and index usage; supports `query`, `category`, `scope`, `domain`, `sort`, `limit`, `offset`, `includeBody`. |
| `dual_mem_list_pending` | Show pending review bundles and proposals with their operations, proposed content and reason. Read-only. Parameters: optional `id`, `query`, `limit`, `offset`. |
| `dual_mem_move` | Move one uniquely matched entry between libraries. Parameters: `from`, `to`, optional `name` or `query`. |
| `dual_mem_delete` | Delete one entry by exact `name`, or a substring `query` that matches exactly one entry. Optional `scope`, `domain`. |
| `dual_mem_create_domain` | Define a shared domain in the user config. Parameters: `name` (lowercase letters, digits, hyphens), `description`. Does not activate it in any project. |
| `dual_mem_update_domain` | Change the description of a defined or built-in shared domain. Parameters: `name`, `description`. |
| `dual_mem_list_domains` | List defined shared domains with active status, entry count and library path. No parameters. |

`dual_mem_upsert` honors the write policy of the target library. Under `confirm`, the result carries a pending id and the entry is not written until the user confirms it in `/dual-mem pending`. Under `off`, the write is refused with an explanatory error. When updating an existing entry, omitting `content` keeps that entry's current body; creating a new entry without `content` is refused with a teaching error. A profile upsert must use the name `user-persona`; any other new name is refused with a teaching error, although legacy extra profile entries may still be rewritten or deleted.

## Libraries and domains

### Built-in shared domains

The package ships four shared domains with automatic detection. A user definition with the same name replaces the built-in description and detection.

| Domain | Activates when |
| --- | --- |
| `pi-plugin` | The working directory is a Pi package checkout (root `package.json` with a `pi` resource manifest) or inside the Pi home. |
| `git` | The working directory is inside any git repository. |
| `java` | The repository root contains `pom.xml`, `build.gradle`, `build.gradle.kts`, `settings.gradle` or `settings.gradle.kts`. |
| `typescript` | The repository root contains `tsconfig.json` or a `package.json` that depends on `typescript`. |

Detected domains become active for the project and open their libraries. A project config cannot switch detected built-in domains off; to keep a domain out of a project, do not declare it in `domains.active` and do not let the detector match.

### Declaring and activating your own domain

Create a domain definition with `dual_mem_create_domain` or by asking the agent, or add an entry under `domains.definitions` in `<agentDir>/pi-dual-mem.json`. A definition holds `description` and optionally `detector` (a path to a `.domain.ts` file or an inline detector name such as `none`).

Activation per project happens in two ways:

- `domains.active` in `<project>/.pi/pi-dual-mem.json` (or user config for all projects): list the domain names to always load in that project.
- A detector: custom detector modules under `domains.detectors`, or the built-in detection above.

Commands:

```text
/dual-mem domains
/dual-mem domain new style-guide "House style rules for our UI code"
/dual-mem domain update style-guide "Updated description"
```

Domain names are `lowercase-letters-digits-hyphens`. To move a fact into a domain once it is active, use `dual_mem_move`.

## Write policy and pending review

`writePolicy` accepts three values per library:

| Value | Behavior |
| --- | --- |
| `auto` | The write lands immediately. |
| `confirm` | The write is stored as a pending proposal and returns a pending id. |
| `off` | The write is refused with a teaching error. |

Defaults: `writePolicy.global` = `auto`, `writePolicy.domain` = `auto`, `writePolicy.profile` = `confirm`. Set them in `<agentDir>/pi-dual-mem.json` or in the project config, or open `/dual-mem config` to edit them in the panel.

Pending proposals are reviewed in the workbench:

```text
/dual-mem pending
```

One card is shown per transactional bundle (a set of operations grouped by the dream agent, for example delete plus upsert) or per legacy single operation. Decisions are persisted with an optional rejection reason. Pending items older than `pending.expireDays` days (default 7) read as withdrawn by the system with reason `expired`; the transition is derived on read, writes nothing, leaves decided history untouched and produces no rejection feedback. The panel title and status bar show the oldest pending age. `y` confirms and `r` rejects the focused item; `c` confirms, `x` rejects and `w` withdraws marked cards (withdrawing a dream proposal records `withdrawn`, not a rejection). Type `/dual-mem` without a valid subcommand to print the one-line usage.

The agent can never apply a pending proposal directly; only the user's decision in the panel applies it. A pending proposal is not memory and is never followed as an instruction.

## The dream cycle

The dream cycle is an optional autonomous memory-maintenance run. It needs a model, configured as `dream.model` in the config file or through `/dual-mem config`; without it the dream commands explain what is missing.

In one round the dream agent reads the project state and the conversation journal, investigates with read-only `dream_*` tools, and stages proposal bundles that wait in `/dual-mem pending`. It never writes, moves or deletes memory directly. Every proposal passes the same content safety scan as tool writes.

Commands:

| Command | Purpose |
| --- | --- |
| `/dual-mem dream-nightly [focus...]` | Run one heavy manual nightly dream cycle now, optionally with a focus request. |
| `/dual-mem dream-say <text...>` | Send a follow-up instruction to the active dream session. |
| `/dual-mem dream-retry` | Retry the last failed round. |
| `/dual-mem dream-reset` | Reset the dream session for the current project. |
| `/dual-mem dream-view [full\|light]` | Print or open a dream transcript (read-only); omitting the mode shows the latest active mode. |
| `/dual-mem dream-stats` | Read the 7-day dream run summary with per-mode cost averages (`full` and `light`). |

Inside the viewer, each tool call is one background block: a pi-style one-line call (`read src/a.ts:3-7`, `$ npm test`), the result label and a three-line output preview. `o` expands arguments, output and folded tool-call runs; `t` and `i` toggle thinking and info labels; `n` and `p` jump to the next and previous dream prompt. The footer shows the scroll position and the active toggles.

Scheduling: `dream.nightly` runs once a night in a silent window; a missed slot (session closed at the slot, or late by more than five minutes) is caught up once on the next scheduling tick (including session start) when it still passes the overlap, budget and freshness gates. `dream.sessionEnd` runs shortly after a session ends, debounced and rate-limited. Both are off by default. Runs are coordinated per project so only one runs at a time, and a run that has nothing new to look at, an overlapping run, or a budget limit ends without consuming a model call where possible.

The dream runtime uses a continuous `pi-durable` session per project. Before each run the session context is reset and a deterministic journal handoff is injected. A run that fails is retried up to three times with backoff. Durable transcripts live under `<dataDir>/dream-durable/` and must be opened read-only.

## Capture

T0 capture is opt-in and records conversation content the dream round can scan later. Keys: `capture.assistant`, `capture.thinking`, `capture.window` (default 120) and `capture.toolCalls` (`enabled`, `paths`, `failures`). All are off by default.

```text
/dual-mem captures
/dual-mem captures clear
```

`captures clear` asks for confirmation before deleting the current project's captured records, and accepts an optional `archive` argument to keep a copy before clearing.

## Retrieval

Two optional features improve recall beyond the index:

- **Lexical search** — `/dual-mem search <query...>` ranks entries across active libraries by weighted term rarity and prints the top five hits. It is read-only.
- **Semantic search** — set `semantic.provider` to a command; the extension sends a JSON request with the query and candidate metadata and applies the returned ranking. See [`semantic-search.md`](semantic-search.md) for the contract. `npm run eval:semantic` evaluates the holdout.
- **Automatic recall** — set `recall.auto.enabled` to `true` to append a bounded read-only block of recalled snippets to each user prompt, limited by `recall.auto.maxChars`, `maxConfirmed` and `maxPending`.

## Configuration

### Files

| File | Scope |
| --- | --- |
| `<agentDir>/pi-dual-mem.json` | User settings for every project. Usually `~/.pi/agent/pi-dual-mem.json`. |
| `<project>/.pi/pi-dual-mem.json` | Project overrides. Only `domains.active` and `writePolicy` are read. |

The user config may carry `"$schema": "https://raw.githubusercontent.com/mystery4f/pi-dual-mem/main/pi-dual-mem.schema.json"`. Every key is listed there. `/dual-mem config` opens an interactive panel grouped by tabs, and `/dual-mem config-fill` writes all defaults to the file. Invalid values warn per key at startup and fall back to the default.

### Key reference

| Key | Default | Meaning |
| --- | --- | --- |
| `dataDir` | `<agentDir>/dual-mem` | Root of all memory, pending, provenance, capture and dream files. |
| `limits.index` | `12000` | Max characters of index lines across all libraries; excess shows as one truncated line. |
| `limits.injection` | `30000` | Max characters of injected prompt content. |
| `limits.entryBody` | `4000` | Max characters of one entry body. |
| `limits.description` | `200` | Max characters of one entry description. |
| `writePolicy.*` | global `auto`, domain `auto`, profile `confirm` | `auto`, `confirm`, `off`. Legacy `self`/`project` keys are accepted for older configs. |
| `domains.definitions` | `{}` | Shared domain definitions: description plus optional detector. |
| `domains.detectors` | `{}` | Custom detector JS module paths (`.domain.ts` or `.domain.mjs`). |
| `domains.defaults` | `[]` | Domains active in every project unless the project says otherwise. |
| `domains.active` | `[]` | Domains to activate in this project (project config). |
| `curate.heuristics` | `true` | Deterministic pre-checks before a write or at dream time. |
| `curate.maxPending` | `5` | Max pending proposals kept from heuristic curation. |
| `pending.expireDays` | `7` | Days a pending item stays live before it reads as withdrawn by the system (no write and no rejection feedback). |
| `capture.*` | all `false`, window `120` | T0 capture switches. |
| `dream.model` | `null` | Model used by dream rounds; without it dream commands are disabled. |
| `dream.nightly.enabled` | `false` | Nightly dream schedule; default at `03:00`, `budget` limits model calls per night. |
| `dream.sessionEnd.enabled` | `false` | Session-end schedule; default 30-second debounce and 10-minute cooldown per project. |
| `dream.candidateSummaryWindow` | `120` | Number of recent entries summarized into the dream context. |
| `semantic.provider` | `null` | External ranking command for semantic search. |
| `recall.auto.enabled` | `false` | Append recalled snippets to each user prompt; related caps have defaults `maxConfirmed` 0, `maxPending` 2, `maxChars` 1200. |
| `debug.enabled` | `false` | Write a debug log; default path `<dataDir>/debug.log`. |
| `project.key`, `project.aliases` | derived | Override project identity when multi-remote detection is not enough; see [`plan-multi-repo-projects.md`](plan-multi-repo-projects.md). |

### Projects with several remotes

Project identity defaults to the git remote. When one repository has several remotes or one project spans several repositories, list them under `project.aliases` so the same self domain is chosen. The rules are in [`plan-multi-repo-projects.md`](plan-multi-repo-projects.md) and ADR-0021.

## Data files and where things live

The complete list with file formats is in [`persistence-architecture.md`](persistence-architecture.md). The main directories:

| Path | Holds |
| --- | --- |
| `<dataDir>/profile/entries/` | The single persona document. |
| `<dataDir>/global/entries/` | Global memory entries. |
| `<dataDir>/domains/self/<project key>/entries/` | Self-domain entries for one project. |
| `<dataDir>/domains/shared/<domain>/entries/` | Shared-domain entries. |
| `<dataDir>/reviews/<project key>/{pending,history}/` | Canonical review records: pending proposals and their immutable decisions. Legacy `pending/` and `provisional/` directories stay beside them for compatibility. |
| `<dataDir>/provenance-<host>.json` | Provenance records for this machine. |
| `<dataDir>/changes-<host>.jsonl` | Append-only change log used by `/dual-mem log` and `undo`. |
| `<dataDir>/captures/` | T0 capture records when enabled. |
| `<dataDir>/dream-durable/` | Durable dream sessions and transcripts; open read-only. |
| `<dataDir>/quarantine/` | Candidates rejected by safety scans. |

Never edit `pi-dual-mem.json` or memory entry files by hand while the plugin is running; state is cached until reload. Use `/dual-mem refresh` after a manual edit outside the plugin.

## Maintenance

- `/dual-mem audit` — read-only check for broken entries, oversized files, orphaned sidecars and misplaced entries.
- `/dual-mem log [n]` — show the last n change-log actions (default 20).
- `/dual-mem undo` — undo the most recent applied write or move after confirmation.
- `/dual-mem refresh` — re-snapshot the prompt sections so new entries are visible in the current session.
- `/dual-mem status reset` — clear usage counters (`<dataDir>/usage-<host>.json` and legacy `usage.json`).
- `/dual-mem quarantine list` — list candidates held back by the content scanner; deleting one needs `quarantine delete <id>`.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Memory sections are missing from the prompt | Run `/dual-mem show`; if the prompt was cached, start a new session or `/dual-mem refresh`. `doctor` reports invalid config keys. |
| A write went to pending instead of landing | `writePolicy` for that library is `confirm`. Confirm in `/dual-mem pending` or change the policy to `auto`. |
| A domain is not loaded | `/dual-mem domains` shows active status and source; check `domains.active` in the project config or the detector result. |
| Dream commands say the model is missing | Set `dream.model` in the config file or `/dual-mem config`. |
| The dream round fails to start | Run `/dual-mem doctor`, then `/dual-mem dream-retry` after fixing the reported problem. |
| The profile library refuses a new name | Only `user-persona` can be created. Update the existing document instead. |
| Logs from the dream runtime cannot be opened | Durable transcripts under `<dataDir>/dream-durable/` must be opened read-only. |

More troubleshooting steps and internals are in [`skills/pi-dual-mem/SKILL.md`](../skills/pi-dual-mem/SKILL.md). Architecture decisions are recorded under [`adr/`](adr/).
