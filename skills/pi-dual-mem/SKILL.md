---
name: pi-dual-mem
description: "Inspect and maintain pi-dual-mem's domain memory and memory curation — triggers: pi-dual-mem, where are memories stored, entry files, domain memory details, activate a shared domain, edit a memory entry by hand, memory curation, curate.heuristics, curate.maxPending, dream, dream.model, manual dream cycle, memory troubleshooting, migrate legacy memory, import-legacy, promote domains, memory section missing from the model's prompt, probe-wire, probe-load, semantic search, semantic.provider, list-memories, usage counters, status reset, provenance, quarantine, trust labels."
metadata:
  author: mystery4f
  version: "2.6"
created: 2026-12-12T23:57
updated: 2026-12-17T14:15
---
# pi-dual-mem maintenance
pi-dual-mem keeps long-term memory as **domain memory**: one global store, plus domains. A domain is one line of work — a pi plugin, a Java service, git practice — not one repository. A project reads its own self domain and every shared domain activated in its settings; a shared domain is one set of files read by every project that activates it.
The model reads and writes through `dual_mem_upsert` / `dual_mem_delete` / `dual_mem_read` / `dual_mem_move` / `dual_mem_list_memories` / `dual_mem_list_domains` / `dual_mem_create_domain`; users can also edit files directly.
## File layout
The default root is `~/.pi/agent/dual-mem` (change it with `pi-dual-mem.dataDir`):
| Store | Default directory |
| --- | --- |
| Global | `~/.pi/agent/dual-mem/global/entries/` (default dataDir) |
| Self domain | `~/.pi/agent/dual-mem/domains/self/<encoded project key>/entries/` |
| Shared domain | `~/.pi/agent/dual-mem/domains/shared/<domain name>/entries/` |
One entry is one Markdown file. Frontmatter holds `name` (≤120 characters; a label, so sentence punctuation at its end is dropped), `type` (`preference`/`architecture`/`decision`/`convention`/`gotcha`/`workflow`/`user-profile`), `description` (≤200), `created`, `modified`; the body is at most 4,000 characters. The file name is a slug of the name and never matters. Writes leave `entries/.index.md`, a generated digest per directory; never edit it. Legacy `MEMORY.md` files stay on disk but are not read; `dataDir/projects/` is renamed to `domains/self/` on first use.
Trust provenance lives in the sidecar `<dataDir>/provenance.json` (level `manual` / `model` / `capture`, source `upsert` / `confirm` / `curate-heuristic` / `curate-model` / `legacy`); quarantine records live under `<dataDir>/quarantine/` and never enter entries, index, snapshots or injection. A missing or damaged sidecar fails closed: every entry reads as `[capture]` and is excluded from injection.
## Domains
- Domain names match `^[a-z][a-z0-9-]{0,63}$`; `self` and `global` are reserved.
- A shared domain must be **defined** before use: `domainDefinitions` in the user config maps a name to a one-line description, at most 200 characters. `dual_mem_create_domain` adds one definition and nothing else; it never edits a project config. Built-in domains ship with the plugin without a description, so no entry is needed; a user definition of the same name replaces the built-in definition and supplies a description.
- A project **activates** domains with `domains` (array of names) in `<project>/.pi/pi-dual-mem.json`; with no such key, the user-level `defaultDomains` applies; a project list replaces the defaults entirely. Built-in domains, user `domainDetectors` rules and `*.domain.ts` files activate without a project entry; detected domains are appended after the explicit list and `/dual-mem status` marks them `(auto: <reason>)`. The self domain is always active.
- Writes and reads name the domain explicitly: `dual_mem_upsert` / `dual_mem_read` / `dual_mem_delete` take `scope` `global` or `domain` plus `domain` = the shared domain name, omitted for the self domain. The old value `project` returns a teaching error that names `self`.
## Settings
Settings live in `<agentDir>/pi-dual-mem.json` (flat keys, `$schema` points at the shipped schema); `<project>/.pi/pi-dual-mem.json` may set `domains` and `writePolicy` only. The old `pi-dual-mem` key in pi's `settings.json` is ignored and reported once at startup:
| Key | Default | Purpose |
| --- | --- | --- |
| `domainDefinitions` | `{}` | `{ "<name>": "<one-line description>" }`, user level |
| `domainDetectors` | `{}` | User-level zero-code auto-detection: `{ "<name>": { description, os?, hostname? } }`; fields ANDed, array entries ORed, at least one condition. See the `pi-dual-mem-domain-detector` skill for `*.domain.ts` |
| `domains` | absent | Shared domains activated in this project; replaces the defaults |
| `defaultDomains` | `[]` | User-level activation used when a project sets no `domains` |
| `indexCharLimit` | `12000` | Budget for the injected index lines; over-budget domains drop their oldest entries first, never the global or self domain |
| `injectionCharLimit` | `30000` | Budget for the injected memory sections |
| `entryBodyCharLimit` | `4000` | Body limit for one entry file |
| `descriptionCharLimit` | `200` | Description limit for one entry |
| `writePolicy` | `{ "global": "auto", "domain": "auto" }` | Per-library write policy: `auto` writes immediately, `confirm` returns a pending id until `/dual-mem confirm <id>`, `off` rejects writes; the v1.1 keys `self`/`project` still apply to the domain library |
| `projectKey` | derived from git | Manual self-domain key; applies to the current settings scope |
| `projectAliases` | `{}` | Maps a derived project key to another key, so several clones share one self domain |
| `dataDir` | `<agentDir>/dual-mem` | Root directory; `~` expands to the user's home and `~/x` is `x` under home |
| `curate.heuristics` | `true` | Rule-based memory curation: proposes candidates with zero model calls; `false` disables it. User-level `<agentDir>/pi-dual-mem.json` only |
| `curate.maxPending` | `5` | Positive integer cap on queued curation candidates; candidates live in the session-local pending queue |
| `dream.model` | `null` | Optional `{ provider, id }` model for `/dual-mem dream`; absent or null disables the command. User-level `<agentDir>/pi-dual-mem.json` only |
| `semantic.provider` | `null` | Optional semantic search command `{ command, args? }` for `dual_mem_list_memories` queries; absent or null disables it with zero spawns. The command gets `{"texts":[...]}` on stdin and returns a JSON array of equal-length numeric vectors; query + filtered entries' name, description and body are sent to it only when configured. Failures warn and fall back to lexical search. User-level only |
Invalid values never crash the plugin: at startup it warns about each invalid key and falls back to the default.
## Entry details
An entry is a summary: what is true, where it lives, or what to do next; the body holds that atomic fact up to the 4,000-character limit. v3 has no separate memory-detail or `notes/` layer (ADR-0016 abolished it). Long details (commands, logs, tables, long lists, steps, design rationale) belong in repository docs such as ADRs, scope docs or README, not in memory; a legacy `notes/<slug>.md` sits next to its old `MEMORY.md` and is not read. Split independent atomic facts into separate entries only when each is a memory-worthy summary.
- `user-profile` entries are distilled profiles of the user (preferences, habits and stable patterns), not logs of single events.
## How the self-domain key is named
The key comes from the current repository's git remotes. The plugin prefers `origin` when it has a usable URL; otherwise it sorts the remotes by name and takes the first usable URL:
- A URL is normalized to `host[:port]/path`, dropping credentials and a trailing `.git`, for example `github.com/owner/repo`.
- With no usable remote, the key is `local/` plus the absolute path of the current directory without its leading separator; local-path remotes do not participate in naming.
- The normalized key is encoded into one safe directory name: path separators become `__`, characters forbidden by Windows and reserved device names are sanitized, and names over 200 bytes are truncated with a short hash suffix.
A manual `projectKey` overrides the derived key; `projectAliases` maps a derived key to another key and applies once.
## Commands and scripts
- `/dual-mem status` — paths, entry counts, per-library provenance counts, percent of each limit, pending ids with provenance/proposal-only details, per-library usage counters (`injections`, `reads`, `lists`, `never read`), snapshot lag, usage file path and provenance file path.
- `/dual-mem status reset` — delete the usage counter sidecar `<dataDir>/usage.json`; human commands such as `status`, `show`, `audit` and `log` do not count as usage.
- `dual_mem_list_memories` — browse active libraries as compact one-line entries; filter by scope/domain/category and ranked query (Latin tokens and CJK bigrams matched as substrings in name, description, or body; each term adds ln(1 + N / df) × field weight name 3, description 2, body 1; matched fields and snippets are shown), sort, paginate with limit/offset, pass includeBody for full bodies, and read each library's index usage; a widget above the editor shows `mem G/S/D` usage percentages (muted labels, green below 70%, amber 70-89%, red 90%+) plus the session's self domain and active shared domains as colored badges.
- `/dual-mem show [global|self|<domain>]` — entries grouped as `## global` / `## domains/shared` / `## domains/self`, each line labeled `[manual]`, `[model]` or `[capture]`; `/dual_mem_read` and `dual_mem_list_memories` show the same labels; `/dual-mem log [n]` — the change log; `/dual-mem undo` — undo the latest write in this workspace.
- `/dual-mem refresh` — take a new snapshot; `/dual-mem confirm <id> [global|self|<domain>]` — apply a `confirm`-policy write or curation candidate, optionally overriding the target library; `/dual-mem reject <id>` — drop a pending curation candidate without changing any library.
- `/dual-mem dream` — run one manual dream cycle: reads all libraries, usage counters, provenance, deterministic findings and recent user messages, asks `dream.model` for a strict `{report, candidates}` JSON object, writes the report under `<dataDir>/dreams/` and queues up to `curate.maxPending` upsert/delete candidates as pending writes (`dream` source, `model` provenance, proposal-only); nothing is written until `/dual-mem confirm <id>`. Quarantined candidates are skipped and never become pending. Disabled with an info notice when `dream.model` is null.
- `/dual-mem domain new <name> "<description>"` — add a shared-domain definition; `dual_mem_list_domains` prints definitions with active state and how to activate one.
- `/dual-mem quarantine` — list quarantined candidates (id, source, rule, time, redacted preview); `/dual-mem quarantine show <id>` — show one redacted record; `/dual-mem quarantine delete <id>` — delete one. Quarantine records are never pending entries, cannot be confirmed, and are not injected or added to snapshots.
- `/dual-mem audit` — read-only: entries that cite `docs/adr` or `docs/scope`, bodies over 2,000 characters, entries untouched for six months, the same name in two stores; findings carry provenance labels.
- `node scripts/list-memories.mjs` — machine-readable listing of every store; `npm run promote:domains` — dry-run candidates for shared domains (self-domain facts that name a domain, or other projects' files with matching keywords); `--approve <n>` moves one, refuses on a name clash, rolls back a failed target write.
- `node scripts/import-legacy.mjs --amaster <dir> --yandy <dir> [--write]` — dry run by default; writes one entry file per old fact into `global/entries` or `domains/self/<project>/entries`, maps legacy types (`user`/`feedback` → `preference`, `project`/`reference` → `architecture`), reports unclassified entries, and skips duplicates by type and body on a rerun.
## Troubleshooting order
- Start with `/dual-mem status`; then `/dual-mem log [n]` for recent writes.
- Memory curation candidates: `/dual-mem status` lists pending ids and their source; `/dual-mem confirm <id> [global|self|<domain>]` writes the entry to the global store, self domain, or named shared domain, and `/dual-mem reject <id>` drops it without touching any library. Candidates are session-local and disappear after a restart.
- Dream disabled or failed: check user-level `dream.model` in `<agentDir>/pi-dual-mem.json` (must be null or `{ provider, id }` with non-empty strings; project config cannot set it). A valid run notifies the report path under `<dataDir>/dreams/`; invalid JSON or schema shows `Dream skipped:` and writes no report; provider errors show `Dream failed:`. Queued candidates show as `pending: N (dream N)` in `/dual-mem status` and disappear after restart; confirmed upserts record `manual` / `curate-model` provenance.
- No rule-based candidates: check `curate.heuristics` in `<agentDir>/pi-dual-mem.json` (the project `.pi/pi-dual-mem.json` cannot set `curate.*`), then whether the sentence was user-authored with a cue word and was not a question, quoted line, path, or fenced code; secret-like sentences are skipped by design, and a duplicate lists the replaceable entry instead of adding a candidate.
- After confirming a candidate, the new entry file is visible immediately to `dual_mem_read`; its index line reaches the model at the next session, compaction, or `/dual-mem refresh`. Check `/dual-mem log [n]` for the recorded write.
- Semantic search not active or failing: set user-level `semantic.provider: { command, args? }` in `<agentDir>/pi-dual-mem.json`; absent or null means zero provider spawns. It runs only for queries with non-empty terms when a provider is configured; invalid config warns at startup and falls back to null. The command receives the query and every category-filtered candidate entry's name/description/body (bodies truncated by the configured entry limit) on stdin as `{"texts":[...]}` and must print a JSON array of equal-length numeric vectors on stdout within 30 seconds; errors or invalid shape show `! Semantic search unavailable:` and return lexical results. No persistent vector cache exists; changing a provider cannot make a disabled run differ from lexical, and fresh-prompt evaluation remains a pending acceptance check. See `docs/semantic-search.md`.
- A `confirm` write is only pending in the current process; after a restart its id no longer exists and the write must be issued again.
- File not found: check `dataDir`, then the three directories above; for a self domain also check that the current directory's git remote matches the one used when the entry was written.
- Written entry not visible to the model: the session uses a frozen snapshot; open a new session, compact, or run `/dual-mem refresh`. `dual_mem_read` always reads disk.
- Entry missing from the model prompt: only provenance `manual` entries are injected. A missing or damaged `<dataDir>/provenance.json` marks every entry `[capture]`, and `/dual-mem status` prints `provenance unavailable:`; entries written by `dual_mem_upsert` or confirmed with `/dual-mem confirm` are `manual`. `/dual-mem refresh` or a new session rebuilds the snapshot after attribution is fixed.
- Write rejected for capacity: `/dual-mem status` shows usage; the plugin never auto-deletes — the user decides. The previous version of a written entry file is kept outside the data directory, mirroring its path under `<dataDir>-bak/` (default `~/.pi/agent/dual-mem-bak/`), as `<slug>.md.bak`.
- Load failure: the message includes `E_MEMORY_UNAVAILABLE` and the path; check write permission and UTF-8 without BOM.
- Rules or entries missing from the model's prompt while `/dual-mem status` looks healthy: prove it on the wire. `npm run probe:load` loads the package through pi's real loader and exits non-zero when the extension was dropped; `npm run probe:wire -- <label> <package>...` sends two prompts to a local stub and prints each request's top-level tags (bodies under `.tmp/wire/`); `npm run probe:scan -- <session.jsonl> [last]` lists what a recorded session carried.
## Editing one entry by hand
- One file per entry under the store's `entries/`; keep the frontmatter keys, `type` one of the seven values, and the body under the limit. Do not create a file named `.index.md`. Editing an existing `[manual]` file keeps its provenance; a brand-new file written directly without a provenance record is `[capture]` and is not injected.
- After saving, run `/dual-mem show <domain>` or `node scripts/list-memories.mjs` to confirm its provenance label and content. New content enters the prompt at the next session, compaction, or `/dual-mem refresh` only while the entry stays `[manual]`; `dual_mem_read` sees it immediately.
