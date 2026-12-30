# Persistence architecture
English | [简体中文](persistence-architecture.zh-CN.md)

This document is the user-facing map of every file and directory `pi-dual-mem` writes or reads as state. It describes the current source, not a future proposal. It is intentionally read-only: no storage format, migration, or behavior is changed by this document.

Verified against the current source on 2026-12-18. Paths under the data directory are shown relative to it unless they are configuration files.

## TL;DR

- The canonical memory is one Markdown file per entry under `<dataDir>/profile/entries/`, `<dataDir>/global/entries/`, `<dataDir>/domains/self/<encoded-project-key>/entries/`, or `<dataDir>/domains/shared/<domain>/entries/`. There is no stored index file; the index is derived on load.
- `provenance-<host>.json`, `usage-<host>.json`, `changes-<host>.jsonl`, and `quarantine/` are sidecars and audit state around entries. They do not replace entries and can be separated from entry content.
- Snapshots and session domain selections are stored as custom entries inside Pi's session JSONL, not as files under `<dataDir>`.
- The ADR-0028 capture/dream pipeline is implemented in the current source and adds `captures/`, `provisional/`, and `dreams/` under `<dataDir>`. The original issue #39 text called these paths planned; they are live stores documented here as implemented.
- User-config backups live next to the user config as `pi-dual-mem.json.bak`; entry files have no automatic backup copies.
- An opt-in debug trace can be written to `<dataDir>/debug.log` (or `debug.path`); it is off by default, never a memory source, and safe to delete.

## Paths and platform layout

The default data directory is `<agentDir>/dual-mem` (commonly `~/.pi/agent/dual-mem`), where `<agentDir>` is Pi's agent directory. `dataDir` in the user config replaces it; `~` and `~/` are expanded and relative values resolve against the process working directory.

The project bucket name is derived by `encodeProjectKey()` in `src/project-key.ts`: path separators become `__`, Windows-forbidden characters become `_`, trailing dots and spaces are removed, Windows device names get a leading `_`, and names over 200 UTF-8 bytes are truncated with a `-<sha2568>` suffix. This is why a project directory looks like `github.com__owner__repo` or `local__home__user__work`.

Windows/POSIX differences:

- The actual filesystem uses the host separator (`\` on Windows, `/` on POSIX). JSON key paths inside `provenance-<host>.json` and `usage-<host>.json` are normalized to `/` on every platform.
- Entry files normalize BOM and CRLF/CR line endings to LF when parsed and are written with LF and one trailing newline.
- Timestamped dream report filenames replace `:` and `.` with `-`, avoiding Windows-invalid characters.
- The encoded project key and entry slug rules exist to keep names legal on Windows and POSIX.

## At a glance

| Store | Location | Format | Authority and owner |
| --- | --- | --- | --- |
| User config | `<agentDir>/pi-dual-mem.json` | JSON | Plugin settings; written by `addDomainDefinition()`, `updateDomainDefinition()`, `fillConfigDefaults()`, and `saveConfigDraft()` in `src/config-writer.ts` |
| Project config | `<project>/.pi/pi-dual-mem.json` | JSON | Only `domains`, `writePolicy`, and tolerated `$schema`; the plugin writes `domains.active` through `activateProjectDomain()` |
| Schema | repo root `pi-dual-mem.schema.json` | JSON Schema draft-07 | Static package file; referenced by `$schema` URL, never written at runtime |
| Entries | `<dataDir>/{profile,global,domains/self/<key>,domains/shared/<domain>}/entries/<slug>.md` | Markdown + line frontmatter | Canonical memory content |
| Provenance | `<dataDir>/provenance-<host>.json` | JSON v1 | Trust labels for entries; sidecar, fail closed |
| Usage | `<dataDir>/usage-<host>.json` | JSON v1 | Observational counters; best effort |
| Change log | `<dataDir>/changes-<host>.jsonl` | JSON Lines | Append-only write/undo journal |
| Debug log | `<dataDir>/debug.log` (or `debug.path`) | Append-only text lines | Diagnostics only; off by default, best effort, never a memory source |
| Quarantine | `<dataDir>/quarantine/<id>.json` | JSON | Rejected unsafe candidates; stores only redacted preview and hash |
| Snapshots | Pi session JSONL custom entry `pi-dual-mem:snapshot` | JSON in session entry | Per-branch frozen injection cache; derived from entries |
| Session domains | Pi session JSONL custom entry `pi-dual-mem:session-domains` | JSON in session entry | Per-session override of active shared domains |
| Domain detectors | `<agentDir>/dual-mem/domain-detectors/{tsconfig.json,*.domain.ts}` | JSON config and TypeScript modules | User detectors; plugin auto-creates only `tsconfig.json` if missing |
| Captures (T0) | `<dataDir>/captures/<encoded-key>/{records,archive}/<id>.json` and `dream.lock` | JSON v1 per record | Raw capture buffer for dream input |
| Provisional candidates (T1) | `<dataDir>/provisional/<encoded-key>/{active,archive}/<dream-id>.json` | JSON | Persistent dream proposals and refused verdicts |
| Review items v2 | `<dataDir>/reviews/<encoded-key>/{pending,history}/<id>.json` and `migrated-v2.json` | ReviewItem JSON v2 + `reviews.lock` | Canonical review records with immutable decision audit and rejection reasons; one-time migration from provisional candidates/bundles |
| Dream output | `<dataDir>/dreams/<timestamp>.md` and `projects/<encoded-key>/checkpoint.json` | Markdown report and JSON checkpoint | Run reports and idempotence state |
| Durable dream runtime (default) | `<dataDir>/dream-durable/<encoded-key>/` | pi-durable JSONL storage (session doc) | One conversation per project plus durable dream checkpoint; enabled by default and requires `dream.model` |
| Pending review queue | Process memory (`src/pending.ts`) | In-memory map | Ephemeral pending writes; not persisted by this store |

## Planned / not implemented yet

At this revision there are no remaining ADR-0028 storage paths that are only planned: `captures/`, `provisional/`, `dreams/`, `dream.lock`, reports, and checkpoints are implemented in `src/capture-store.ts`, `src/provisional-store.ts`, and `src/dream.ts`. Issue #39 was written before those files landed and called them planned; this document treats them as live storage instead of leaving stale "planned" labels. Any future storage addition should get its own section here.

## Configuration files

### User config: `<agentDir>/pi-dual-mem.json`

Purpose: the only file for plugin-wide settings. It is JSON (not YAML) with top-level scalars and nested groups, read by `loadConfig()` in `src/config.ts` through `userConfigPath(agentDir)`.

Owned keys follow `pi-dual-mem.schema.json`: top-level `dataDir` and `writePolicy`, plus grouped objects `limits` (`index`, `injection`, `entryBody`, `description`), `project` (`key`, `aliases`), `domains` (`definitions`, `detectors`, `defaults`, `active`), `curate` (`heuristics`, `maxPending`), `pending` (`expireDays`), `capture` (`assistant`, `thinking`, `window`, `toolCalls`), `dream` (`model`, `nightly`, `sessionEnd`, `durable`, `candidateSummaryWindow`), `semantic` (`provider`), `recall` (`auto`: `enabled`, `maxConfirmed`, `maxPending`, `maxChars`), and `debug` (`enabled`, `path`). Group fields are addressed as dotted paths in prose below; the old top-level limit keys (`indexCharLimit`, `injectionCharLimit`, `entryBodyCharLimit`, `descriptionCharLimit`), `projectKey`, `projectAliases`, `domainDefinitions`, `domainDetectors`, `defaultDomains`, the old `domains` array, and old flat dotted keys (`curate.*`, `dream.*`, `semantic.provider`) are not read or aliased. The schema has `additionalProperties: false`. Invalid values produce a warning and fall back to defaults; the plugin still loads. A missing file is normal; a broken JSON file produces a warning and is treated as absent. Automatic recall is off by default; when enabled, `recall.auto.maxConfirmed` defaults to 0 so recall surfaces only pending review proposals unless set above 0 to opt into confirmed entries, because the resident index already carries confirmed entries.

Writers: `addDomainDefinition()`, `fillConfigDefaults()`, `loadConfigDraft()`, and `saveConfigDraft()` in `src/config-writer.ts`. `addDomainDefinition()` is reached from `/dual-mem domain new` and the `dual_mem_create_domain` tool; it validates the new domain name/description and existing `domains.definitions` shape. `fillConfigDefaults()` is reached from `/dual-mem config-fill` and adds every missing default key. `/dual-mem config` opens the editor-slot config panel (`src/ui/config-panel.ts`), which loads a draft through `loadConfigDraft()` (defaults overlaid in memory; existing values, unknown keys and a custom `$schema` preserved), validates values inline, and writes only on explicit save through `saveConfigDraft()` (resolver warnings refuse the whole write; unchanged drafts are not rewritten; changed files are backed up first). All writers read the existing object and, when the file changes:

- copy an existing file to `<configPath>.bak` (overwriting the previous backup),
- write `<configPath>.tmp`,
- atomically rename the temporary file to the config path.

Refusals leave the file byte-for-byte unchanged. There is no lock around this config write. On a failed write a `.tmp` file may remain. The plugin preserves unknown existing keys when rewriting after a successful validation, and writes `$schema` first when setting a domain definition.

Example:

```json
{
  "$schema": "https://raw.githubusercontent.com/mystery4f/pi-dual-mem/main/pi-dual-mem.schema.json",
  "dataDir": "~/.pi/agent/dual-mem",
  "limits": {
    "index": 12000,
    "injection": 30000,
    "entryBody": 4000,
    "description": 200
  },
  "domains": {
    "definitions": {
      "pi-plugin": "Knowledge about Pi plugins"
    },
    "detectors": {},
    "defaults": [],
    "active": []
  },
  "project": {
    "aliases": {}
  },
  "capture": {
    "assistant": false,
    "thinking": false,
    "window": 120,
    "toolCalls": { "enabled": false, "paths": false, "failures": false }
  },
  "curate": { "heuristics": true, "maxPending": 5 },
  "pending": { "expireDays": 7 },
  "dream": {
    "model": null,
    "nightly": { "enabled": false, "at": "03:00" },
    "sessionEnd": { "enabled": false },
    "durable": { "enabled": true },
    "candidateSummaryWindow": 120
  },
  "semantic": { "provider": null },
  "debug": { "enabled": false }
}
```

### Project config: `<project>/.pi/pi-dual-mem.json`

Purpose: per-project overrides read by `projectConfigPath(cwd)` in `src/config.ts`. Only top-level keys in `PROJECT_CONFIG_KEYS` are accepted: `domains` and `writePolicy`; `$schema` is tolerated and ignored for validation. Inside `domains` a project file may set only `active`; other subkeys warn and are ignored, and project `domains.active` replaces the user-level `domains.defaults` wholesale while preserving user definitions and detectors. Other top-level keys produce a warning and are deleted from the effective project values. Arrays replace the user-level array wholesale. The file is read-only for the plugin; no code writes it, so activating a domain in a project is a manual edit (or a `/dual-mem domains` session override stored in the session JSONL).

A missing file is normal. Invalid JSON or a non-object value produces a warning and is treated as absent; invalid individual values warn and use defaults. The legacy `settings.json` key `"pi-dual-mem"` is no longer read; a warning points to the new config file.

### Schema: `pi-dual-mem.schema.json`

Purpose: editor validation for user and project config files. It lives at the package/repository root, is included in the packaged files, and is not copied into the data directory. Both config readers accept a `$schema` key; the writer defaults it to `SCHEMA_URL` from `src/config.ts`.

## Core memory: entries and derived indexes

### Entry libraries

`DomainLayout` and `DomainStores` (`src/domain-store.ts`, `src/domain-stores.ts`) map locations to directories:

- profile: `<dataDir>/profile/entries/`
- global: `<dataDir>/global/entries/`
- self (current project): `<dataDir>/domains/self/<encodedProjectKey>/entries/`
- shared domain: `<dataDir>/domains/shared/<domain-name>/entries/`
`MemoryLocation` is `"profile"`, `"global"`, `"self"`, or a shared domain name. The profile library resolves before global; shared stores are resolved in activation order; undefined active domains are skipped with a warning.

Legacy layout: an older `<dataDir>/projects/<encodedKey>/MEMORY.md` (and optional `.dates.json`) is migrated on first resolution if the self-domain directory does not exist. The old directory is renamed to `domains/self/<encodedKey>/`, each `MEMORY.md` line becomes an entry file, and the original is kept as `MEMORY.md.bak` next to the entries directory. Legacy `notes/`, `MEMORY.md.dates.json`, and dated `MEMORY.md.bak.*` are not converted or moved; they stay inside `domains/self/<encodedKey>/`. If both old and new directories exist, the old one is left untouched with a warning. The migration is idempotent and runs only while the legacy file/directory exists; see `migrateLegacyProject()` and `convertLegacyMemoryFile()` in `src/domain-store.ts`.

### Entry file format

`src/entry-file.ts` defines a deliberately minimal Markdown format: a line-oriented frontmatter block, not general YAML. Known keys are only `name`, `description`, `type`, `created`, `modified`. `name` is required; `description` is optional (the index derives one from the body when absent); `type` is one of `preference`, `architecture`, `decision`, `convention`, `gotcha`, `workflow`. Unknown keys or an unclosed block make the file invalid.

```markdown
---
name: Check git state before editing
description: Verify branch and dirty files before touching a worktree
type: convention
created: 2026-12-17T10:00:00.000Z
modified: 2026-12-17T10:00:00.000Z
---

Run `git --no-pager status -sb` before editing files.
```

Limits from `src/entry-file.ts` and config: name at most 120 characters, body default 4,000 characters, description default 200 characters, and a derived index budget default 12,000 characters per library (`indexCharLimit`). The body is stored as-is apart from line-ending normalization and trimming leading/trailing blank lines; injection sends only the derived index line, never the body.

The filename is a slug from `slugForName()`: forbidden filename characters become `_`, trailing dots/spaces are removed, empty names become `entry`, and names over 80 UTF-8 bytes are truncated to a whole character plus `-<sha256[0..8]>`. If a file named `<slug>.md` already exists for a new entry, `freeSlugPath()` tries `<slug>-2.md`, `<slug>-3.md`, and so on. The entry's logical key is its frontmatter `name`, not its filename.

### Read, write, and corruption behavior

`EntryStore` in `src/entry-store.ts` reads every `*.md` in the library directory except `*.md.bak`; missing directories read as empty. Invalid files are skipped, collected as `InvalidEntryFile` entries with a reason, and reported by status/audit rather than repaired automatically. Sorting for the derived index is by category order, creation timestamp, then name.

Every upsert and delete takes the library lock `<entriesDir>.lock` through `withLock()` in `src/store.ts` (exclusive `open("wx")`, waits up to 2 seconds, treats a lock file as stale after 10 seconds, renews it while the holder works through a heartbeat, and removes it in `finally` only when the owner token inside is its own). Every overwrite writes through `atomicWrite()` in `src/file-lock.ts`: a temporary file in the target directory, then `renameWithRetry` onto the target. When the rename fails, the previous file stays complete and valid, and a `.tmp-` file may remain. No automatic backup copy is kept. Deletion removes the entry file. Cross-library moves in `src/entry-move.ts` write the target first, delete the source, and attempt to roll back the target if source deletion fails; the two libraries use separate locks, so a crash between those steps is not atomic across both stores.

Who writes entries: `dual_mem_upsert`, `dual_mem_delete`, `dual_mem_move`, `/dual-mem undo`, deletes confirmed in the `/dual-mem memory` panel, pending writes confirmed in `/dual-mem pending`, confirmed heuristic curation, and confirmed dream candidates. Who reads them: injection snapshot construction, `dual_mem_read`, `dual_mem_list_memories`, the `/dual-mem memory` panel and `/dual-mem show` (both scan through `readLibraryReports`), status/audit, legacy migration, and dream scans. Pending review details: `dual_mem_list_pending` reads pending review items read-only from the canonical `reviews/<encoded-key>/pending/` queue and legacy pending bundles and candidates through `src/recall-pending.ts`; it never applies or confirms them.

There is no stored index or capacity counter other than reading the entry files. Deleting entry files is deleting memory. Invalid entry files are never silently removed by the plugin.

## Sidecar and audit stores

Cross-machine sidecars carry a host suffix: provenance, usage, and change-log files are written as `<name>-<host>.<ext>` (for example `changes-<host>.jsonl`), where `<host>` is the lowercased `os.hostname()` with runs of characters outside `[a-z0-9-]` replaced by `-`. Writes always go to the local host file; reads merge every host file (`listHostScopedFiles()` in `src/host-file.ts`) together with the legacy unsuffixed file when present, and skip `.sync-conflict-*` copies. Usage mutations read-modify-write only the local file so remote counters are never duplicated into it; merged reads sum `injections`, `reads`, and `lists` per key and keep the latest `lastUsedAt`. Provenance merged reads keep the newest `createdAt` per key and return `ok: true` whenever at least one provenance file exists and parses cleanly (an empty `entries` object is valid); no file, or any unreadable/invalid file, fails closed. Change-log merged reads dedupe by `id` and sort by `timestamp`. Dream project activity files also carry the suffix (`dreams/activity/<encoded-project-key>-<host>.json`) and merged reads take the newest `updatedAt`/`observedAtMs`.

### Provenance: `<dataDir>/provenance-<host>.json`

Purpose: remember the trust level and origin of each entry without modifying entry Markdown. `src/provenance.ts` guards it with `<path>.lock` and atomic temp+rename; provenance operations are best effort and never throw from memory write paths.

Format: JSON object with `version: 1` and `entries`, keyed by store-relative entry directory plus entry name using `/` on every platform. Example keys look like `global/entries/<entry-name>` or `domains/shared/pi-plugin/entries/<entry-name>`.

```json
{
  "version": 1,
  "entries": {
    "global/entries/Check git state before editing": {
      "level": "manual",
      "source": "upsert",
      "createdAt": "2026-12-17T10:00:00.000Z"
    }
  }
}
```

Levels are `manual`, `model`, and `capture`; sources are `upsert`, `confirm`, `curate-heuristic`, `curate-model`, and `legacy`. Direct tool writes record `manual`/`upsert`; confirmed pending tool writes record `manual`/`confirm`; confirmed heuristic curation records `manual`/`curate-heuristic`; confirmed dream candidates record `manual`/`curate-model` (the write itself is still marked manual because a person confirmed it); a reset rebuilds all existing targets as `manual`/`legacy`. Moves preserve the source record's level/source/createdAt; deletes remove it. `model` and `capture` labels never pass the current injection gate, which accepts only `manual`.

Missing, unreadable, or invalid sidecars fail closed: `read()` returns `ok: false` when no provenance file exists or when any file is unreadable or invalid; an existing file with an empty `entries` object still returns `ok: true` with empty records; every entry resolves to `capture`, and therefore none passes the `manual` injection gate until the sidecar is repaired. Validation rejects the whole sidecar if any record or the top-level shape is invalid; it does not salvage individual records. A reset helper exists as `ProvenanceStore.reset()` in `src/provenance.ts`, but no `/dual-mem` command or tool in the current source calls it; recovery today is manual repair/replacement or a code-level call, and the UI warns about the unavailable sidecar. `reset()` rewrites only the local host file with fresh `createdAt` timestamps, so its records win the merged read while other hosts' files remain until rewritten. Deleting the sidecar is not a no-op: it removes trust labels and suppresses injection until recreated.

### Usage: `<dataDir>/usage-<host>.json`

Purpose: observational counters for injected, read, and listed entries. `src/usage.ts` uses `<path>.lock` and temp+rename; all mutations swallow lock/write errors because usage must never fail a memory operation.

Format: version 1 with store-relative entry-directory keys, the same normalization as provenance (`global/entries/<name>`, `domains/self/<encoded>/entries/<name>`, `domains/shared/<domain>/entries/<name>`). Each record has integer `injections`, `reads`, and `lists`, plus optional ISO `lastUsedAt`.

```json
{
  "version": 1,
  "entries": {
    "global/entries/Check git state before editing": {
      "injections": 3,
      "reads": 1,
      "lists": 0,
      "lastUsedAt": "2026-12-17T10:05:00.000Z"
    }
  }
}
```

Writers call `recordInjections()` when a new frozen snapshot is captured (not when an existing snapshot is reused, and status peeks pass `recordUsage: false`), `recordRead()` for a unique successful named read, `recordLists()` for each entry actually returned by a list page, `deleteEntry()` on a successful delete, and `moveEntry()` on a successful move. `/dual-mem status reset` calls `reset()`, which deletes every host's `usage-*.json` and the legacy `usage.json` under the same lock. Mutations read-modify-write only the local host file; `read()` merges all host files and sums counters. A missing or damaged file is treated as empty on the next read/write; the plugin never fails memory operations because of it. Counters have no automatic retention or migration and undo does not roll them back. `status`, audit, deterministic dream findings, and reports read them; deleting the file merely resets counters.

### Change log: `<dataDir>/changes-<host>.jsonl`

Purpose: append-only history used by `/dual-mem log` and `/dual-mem undo`. `ChangeLog` in `src/changes.ts` appends one JSON object followed by a newline with `appendFile` to the local host file (`changes-<host>.jsonl`); there is no lock, rotation, or retention limit. `read()` merges every `changes-*.jsonl` and the legacy `changes.jsonl`, dedupes by `id`, sorts by `timestamp`, and skips blank lines, malformed JSON, and records failing shape validation; a missing file reads as an empty list.

Example record (fields vary by operation; optional fields are omitted on older records):

```json
{"id":"8b6c...","timestamp":"2026-12-17T10:00:00.000Z","scope":"global","operation":"upsert","oldContent":null,"newContent":"Run git status before editing.","oldCategory":null,"newCategory":"convention","name":"Check git state before editing","oldDescription":null,"newDescription":"Verify branch and dirty files","storePath":"/home/user/.pi/agent/dual-mem/global/entries"}
```

Operations are `upsert`, `delete`, `move`, and `undo`; records carry old/new content, categories and descriptions, scope/domain, optional target scope/domain for moves, `undoneId` for undo records, and source/target store paths. Successful non-unchanged writes append records; undo appends an `undo` record rather than editing history. Deleting the file loses undo and log history but does not change entries. A partially written line affects only that line on subsequent reads.

### Quarantine: `<dataDir>/quarantine/<id>.json`

Purpose: retain evidence about unsafe curated or model-proposed text without persisting the unsafe original. `QuarantineStore` in `src/quarantine.ts` writes one JSON file per record with `<id>` of the form `q-<uuid>`, using a temporary file and rename; there is no lock because ids are unique. `list()` ignores unreadable or invalid files and a missing directory is empty; `get()` validates the id and file contents; `delete()` removes one record file. Records have no automatic expiry.

```json
{
  "id": "q-2f7c...",
  "source": "model",
  "rule": "prompt-override",
  "preview": "[REDACTED] preview text ...",
  "originalHash": "sha256-of-original",
  "createdAt": "2026-12-17T10:00:00.000Z"
}
```

Rules are `injection-tag`, `role-marker`, `prompt-override`, `secret-private-key`, `secret-assignment`, and `secret-token`. `preview` is redacted and neutralized, capped at about 240 characters; `originalHash` is SHA-256 of the original text; the raw original is never stored. `source: "capture"` is used by heuristic curation (`src/curate.ts`); `source: "model"` is used by dream candidate processing (`src/dream.ts`). Raw capture sanitization rejects injection-like user prompts before T0 writing and does not create a quarantine record. The directory is referenced by `/dual-mem quarantine list|show|delete`; deleting records does not change entries.

### Debug log: `<dataDir>/debug.log`

Purpose: opt-in diagnostic trace of plugin activity, written by the unified logger in `src/debug.ts`. It is off by default and is never a memory source; entries never depend on it. The path comes from user config `debug.path` (with `~` expansion) and defaults to `<dataDir>/debug.log`.

Rules:
- Configuration is user-level only. A project config that tries to set `debug` (or any top-level key other than `domains` and `writePolicy`) is ignored with a warning, so a project file can never turn logging on.
- Each record is one line: an ISO timestamp, a module prefix such as `[pi-dual-mem:config]`, `[pi-dual-mem:session]`, `[pi-dual-mem:inject]`, `[pi-dual-mem:capture]`, `[pi-dual-mem:dream]`, or `[pi-dual-mem:tools]`, the event name, and an optional JSON snapshot.
- Snapshots on key nodes (`session_start`, `before_agent_start`, `session_compact`, `session_tree`, `agent_settled`, status construction, tool errors, capture appends, dream progress) cover the config summary, active and defined domains, per-library entry counts and index usage, snapshot/injection budget, pending and dream progress, capture counts, and tool errors.
- Entry bodies, descriptions, rendered text, secrets, tokens, API keys, and auth headers are never logged; the logger redacts matching keys and truncates long strings and arrays.
- Appends are best effort: the parent directory is created on demand, write failures are swallowed so they never reach hooks, tools, or the main flow, and concurrent writes are serialized in-process so records are never interleaved or truncated.
- Tests can call `debugLogger.flush()` to await queued writes. Deleting `debug.log` at any time loses nothing but the trace.

## Session-scoped state (inside Pi session JSONL)

These are not files under `<dataDir>`. They are written by `pi.appendEntry()` into the active Pi session JSONL managed by Pi core; their lifecycle follows session branch/fork/compaction/resume.

### Snapshot: custom type `pi-dual-mem:snapshot`

`SnapshotService` in `src/snapshot.ts` captures the rendered `global` and `domains` blocks and budget metadata once, then persists a custom entry:

```json
{
  "sessionId": "session-id",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "global": "- [convention] ...",
  "domains": "...",
  "budget": { "limit": 30000, "used": 1200, "hidden": 0, "overLimitBy": 0, "unreadable": [] }
}
```

`ensure()` reuses the newest snapshot on the branch for the session, including the fork fallback behavior, avoiding recapture; `refresh()` captures again and appends another entry. `findLatestSnapshot()` ignores malformed or legacy-incompatible payloads; old snapshots with `project` instead of `domains` remain readable as legacy self text. A missing or corrupt custom entry simply causes a fresh capture when needed. The snapshot is derived from entries and is safe to lose when the session is discarded; deleting it from a live session loses the frozen view until refresh/compaction. Sessions are managed by Pi, not the plugin.

### Session domains: custom type `pi-dual-mem:session-domains`

`src/session-domains.ts` stores the `/dual-mem domains` selection as:

```json
{
  "sessionId": "session-id",
  "domains": ["pi-plugin", "git"],
  "createdAt": "2026-12-17T10:00:00.000Z"
}
```

The newest valid matching entry on the branch wins; fork fallback uses the newest entry on the branch. Missing or invalid entries fall back to the config's active domain list. The entry overrides shared-domain activation for that session only and never edits `.pi/pi-dual-mem.json`.

### Pending review queue (in memory)

`PendingWrites` in `src/pending.ts` is a process-local map of pending writes created under `writePolicy: "confirm"`. Tool writes and heuristic/heuristic-confirmed writes held for confirmation get ids like `pending-1`; they are not persisted by this queue and are lost on reload/restart unless something else (such as a dream candidate) persisted a corresponding provisional record. Confirmation executes the stored callback and records provenance/change-log/usage side effects; rejection calls the optional reject hook. Dream candidates are durable provisional records under `provisional/` and are the authoritative shared active pool: `src/pending-reconcile.ts` builds shared pending handles, and sessions pull-reconcile them at session start, status refresh and pending panel open/confirm/reject. Shared and local entries merge by id in the panel and status counts (`shared`/`local`/`refused`); a candidate handled or refused by another session is reported stale and removed instead of being applied twice, and a read failure keeps the previous shared view without pruning. Confirmation executes the stored callback (shared candidates delegate to the provisional operation) and records provenance/change-log/usage side effects; rejection marks shared candidates refused. Tool and heuristic writes remain process-local and disappear on restart; do not confuse the two lifetimes.

## Domain detectors and metadata

`src/domain-detectors.ts` reads user-defined detector modules from `<agentDir>/dual-mem/domain-detectors/`, sorted `*.domain.ts`, through a TypeScript-aware loader (`createRequire` with a generated loader path). The plugin does not write any `*.domain.ts`; those files belong to the user (for example the `code.domain.ts` observed on this machine).

The plugin auto-creates the `domain-detectors/` directory and `tsconfig.json` on first use if missing, with strict TypeScript settings and an include for `**/*.domain.ts`. An existing `tsconfig.json` is never overwritten. Invalid detector exports, load errors, duplicate names, throw during `detect()`, or non-boolean results produce warnings and are ignored for that read. There is no extra domain-metadata file under the data directory: domain definitions live in user config `domainDefinitions`, zero-code detector rules in `domainDetectors`, and shared-domain entries in `domains/shared/<name>/entries/`.

## ADR-0028 capture / dream pipeline (implemented)

The pipeline is project-scoped by `encodeProjectKey(projectKey)` and stores raw observations, dream proposals, run reports, and checkpoints as separate stores. It never writes formal memory entries directly; a person must confirm a proposal.

### T0 captures: `<dataDir>/captures/<encoded-key>/`

Layout and ownership:

- `records/<id>.json`: active capture records written by capture hooks in `src/index.ts` and `CaptureStore` in `src/capture-store.ts`.
- `archive/<id>.json`: records moved here by retention cleanup or legacy archive recovery.
- `dream.lock`: per-project dream lease file holding `{ v: 2, token, pid, hostname, sessionId, startedAt }`; the holder refreshes its mtime every 30 seconds.

Record format `CaptureRecord` (`v: 1`, `id`, `projectKey`, `root`, `cwd`, `sessionId`, `createdAt`, `kind`, plus kind-specific fields):

- `kind: "user"`: `text` = the user prompt after secret redaction and injection scan.
- `kind: "tool"`: a bounded tool observation, only when `capture.toolCalls` allows it. `tool: { name, outcome: "ok"|"failed", path?, error? }`; `path` comes only from `file_path`/`path`/`notebook_path`/`filePath` (written when `paths` is on), `error` is a one-line redacted excerpt of at most 400 characters for failed calls. Legacy records with `target` stay readable and unmodified.
- `kind: "assistant"`: optional `text` and/or `thinking`, only when `capture.assistant` / `capture.thinking` are enabled (both default `false`).

```json
{
  "v": 1,
  "id": "20261217T100000123Z-6ce9053f",
  "projectKey": "github.com__mystery4f__pi-dual-mem",
  "root": "/home/user/work/pi-dual-mem",
  "cwd": "/home/user/work/pi-dual-mem",
  "sessionId": "session-id",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "kind": "user",
  "text": "Please check the persistence docs."
}
```

Lifecycle and failure behavior:

- Writes are serialized per session in process, written to `<path>.tmp-<pid>-<time>` and atomically renamed to `<id>.json`; an active project is capped at 10,000 records. The 10-second dedupe window is per session/kind; user/assistant text is redacted and injection-scanned (no body truncation); tool record path (240 characters), error (400 characters) and legacy target fields are redacted and collapsed to one line before truncation; injection-rule matches are skipped rather than stored; failures warn at most once per session in the hook caller.
- Reads ignore missing directories; corrupt or invalid JSON files are counted as `unreadable` and left on disk. `scanSnapshot()` reads the latest `capture.window` active records (default 120), or only active records after a mode read position when one is supplied, and reports `outsideWindow` as unread records beyond the window; `readHistory()` reads active plus archive, deduped by id and sorted chronologically, for dream context. The dream prompt summarizes the latest `dream.candidateSummaryWindow` provisional candidates (default 120).
- `archive()` atomically renames selected active files into `archive/`; a missing source with an existing archive target counts as moved (idempotent retry). Failed moves stay active. `archiveExpired()` moves active records older than the fixed 30-day `CAPTURE_RETENTION_MS` window into `archive/` and runs before each dream scan; reading captures never archives them, and each dream mode tracks its own read position in its checkpoint. Archive files have no automatic retention or pruning; deleting active records loses active observations and deleting archive records changes the history later fed to dream context.

### T1 provisional candidates: `<dataDir>/provisional/<encoded-key>/`

Layout and format:

- `active/<id>.json`: pending and refused candidates.
- `archive/<id>.json`: candidates moved here after a successful confirmation.

`ProvisionalStore` in `src/provisional-store.ts` derives the id as `dream-<first 8 hex of sha256(projectKey + "\\n" + signature)>`, where signature is `action|scope|domain|normalized-name`. A candidate contains `id`, `projectKey`, `action: "upsert"|"delete"`, `scope: "global"|"domain"`, optional `domain`, `category`, `name`, `description`, optional `content`, `reason`, `status: "pending"|"refused"`, `source: "dream"`, `createdAt`, `updatedAt`, and optional `scan: { total, scanned, outsideWindow }`.

```json
{
  "id": "dream-274ffb53",
  "projectKey": "github.com__mystery4f__pi-dual-mem",
  "action": "upsert",
  "scope": "domain",
  "domain": "pi-plugin",
  "category": "gotcha",
  "name": "Do not edit files with bash",
  "description": "Use the anchored edit tool instead",
  "content": "...",
  "status": "pending",
  "source": "dream",
  "createdAt": "2026-12-17T10:00:00.000Z",
  "updatedAt": "2026-12-17T10:00:00.000Z"
}
```

Lifecycle: save writes `<id>.json` through temp+rename; existing ids keep their prior status and creation time while updating content; rejection writes `status: "refused"` into the active file, keeping the text and verdict for future dream summaries and collision checks; confirmation moves the file to `archive/`; `listActive()` ignores corrupt files. Candidate mutations serialize per candidate with `active/<id>.json.lock` (token, pid and timestamp; stale after 30 seconds without an update; callers wait up to 5 seconds): save, refusal, archive and the `withPendingCandidate` confirm transaction cross sessions safely, confirm holds the lock across the memory write and archive, and concurrent confirm/reject has one winner while the loser returns stale. `runDream` snapshots active candidate signatures at run start and skips a signature that disappeared before the save phase, so a candidate confirmed during scan or model wait is not recreated; a save returning a refused verdict records `refused-collision` and is not queued. Active and archive files have no automatic expiry; refused records stay in `active/` intentionally as durable verdicts, and archive files are not loaded by the active list.

### Proposal bundles and transactions: `<dataDir>/provisional/<encoded-key>/bundles/` and `<dataDir>/transactions/<encoded-key>/`

`BundleStore` in `src/bundle-store.ts` persists ordered groups of related dream operations separately from singleton provisional candidates. `active/<bundle-id>.json` holds pending, refused and withdrawn bundles, `archive/<bundle-id>.json` receives confirmed bundles, and `bundles.lock` serializes bundle writes. A bundle's id is `bundle-<first 8 hex of sha256(projectKey + "\n" + summary + "\n" + operation identities)>`. Operations support `upsert`, `delete`, `create_domain`, and `update_domain`; moves are expressed as a `delete` plus an `upsert` in one bundle. Each operation carries a baseline fingerprint: `absent` or a SHA-256 hash for an entry (name, type, description, body), and a SHA-256 hash for a shared domain definition plus activation state.

`src/bundle-transaction.ts` validates the whole bundle, captures baselines at proposal time with `createBundleProposal()`, and confirms or refuses it with `confirmBundle()` / `rejectBundle()`. Execution order is domain operations, then deletes, then upserts. Confirmation holds `bundles.lock` and every affected library lock (`<entries-dir>.lock`, sorted by path), preflights all operations against live state, and rejects changed baselines with `E_STALE` before writing anything. It snapshots affected entry directories, bundle directories, user and project config files plus their `.bak` files, and `changes-<host>.jsonl` into `<dataDir>/transactions/<encoded-key>/<bundle-id>-<transaction-id>.json` before applying operations. A failure rolls the snapshots back and removes the journal; a crash leaves the journal for `recoverBundleTransactions()`, which rolls back `prepared` journals and finalizes `committed` journals by archiving the bundle. A corrupt journal fails closed and stays on disk for inspection. Applied entry changes append normal `changes-<host>.jsonl` records; `/dual-mem undo` still reverses the latest individual record.

### Canonical review store and rejection feedback: `<dataDir>/reviews/<encoded-key>/`

`ReviewStore` in `src/review-store.ts` owns canonical `ReviewItem` v2 records (`schema: 2`). `pending/<id>.json` holds pending items; `history/<id>.json` holds applied, rejected, refused and withdrawn items with an immutable `decision` audit (`outcome`: `confirmed`/`rejected`/`refused`/`withdrawn`, `by`: `user`/`policy`/`dream`/`system`, optional `code`/`note`/`reason`, `at`). A persisted `withdrawn` item is only reachable from a pending dream-source item through `withdrawPending()` or `withdrawBundle()`; it is excluded from `recentRejections()` and rejection-feedback fingerprints. Pending items older than `pending.expireDays` (default 7) are projected on read as `withdrawn` with `decision: { outcome: "withdrawn", by: "system", reason: "expired", at }` (ADR-0109): the projection writes nothing, produces no rejection feedback and never changes decided history records. Writes use temp+rename and the project lock `reviews.lock`. On first read, existing provisional singleton candidates and proposal bundles are migrated once into v2 while preserving ids, statuses, signatures and operations; `<dataDir>/reviews/<encoded-key>/migrated-v2.json` marks completion and records the total canonical `pending` and `history` item counts present after migration. A deterministic legacy candidate id can legitimately appear in both `active/` and `archive/`: migration keeps the active record under the original id, writes archived duplicates under deterministic `<id>-archive` ids (with numeric suffixes when needed) so both decisions survive, and retries/syncs match the same ids without writing duplicates. All legacy inputs and conflicts with existing canonical files are validated before any canonical write; a write failure rolls back newly written files, and a retry resumes from partially written canonical items by matching id, signature and status. Corrupt legacy JSON raises `ReviewMigrationError` with the file paths and leaves legacy files untouched; conflicting canonical items still fail closed. Legacy provisional/bundle directories remain in place for transaction compatibility; `confirmBundle()` / `rejectBundle()` record canonical decisions through `recordDecision`. Decisions cannot be overwritten (stale updates return `E_STALE`). The canonical store does not expose a cross-status conflict query; rejected and refused signatures reach dream duplicate avoidance through `recentRejections()` feedback, while pending candidates remain in the provisional pool. Syncthing conflict copies (`<id>.sync-conflict-YYYYMMDD-HHMMSS-<host>.json`) are merged on the next locked listing through `src/store/sync-conflict.ts` (ADR-0106): identical copies are deleted, same-outcome copies keep the newer `updatedAt` record with a `merged <copy name>` line appended to `decision.note`, and diverging outcomes stay untouched as a `conflict` state derived from disk on every read (never a sidecar), shown in `/dual-mem pending`, counted in the pending summary, listed by `/dual-mem conflicts` and `doctor`, and resolved by writing the chosen side back to the canonical path. Legacy active bundles and entry Markdown files use the same module; entry bodies are never auto-merged. Rejection codes are `duplicate`, `not-worth`, `wrong-scope`, `wrong-domain`, `wrong-category`, `bad-wording`, `unsafe` and `other`; the note is optional. `recentRejections()` returns at most the latest 10 (limit capped at 50) user-rejected or policy-refused items with signature, action/target/domain, operation summaries, code/note and timestamp; fields are single-line, control characters are stripped, quarantine-scanner matches are replaced with `[redacted]`, and fields are truncated. Rejected full bodies are never returned. `buildDreamPrompt` and `dream_list_candidates` include this feedback with anti-repeat guidance and distinguish `user-rejected` from `policy-refused`.

### Dream run: `<dataDir>/dreams/` and project checkpoints

`src/dream-run.ts` coordinates a manual `/dual-mem dream-nightly` through four phases: `prepareRun` (lock, scan, input assembly), `executeRun` (model/executor, admission), `finalizeRun` (checkpoint, archive, report, journal, notices) and `failRun` (failure report, journal, lock release), sharing one session object. Trigger decisions are pure planners: `planPendingTrigger(input)` in `src/dream-dispatch.ts` returns the action (`none`/`run`), reasons (`manual`, `session-end`, `nightly`), claims (`manual`, `rerun`), eligibility flags and optional `retryAfter`/`discardRerun`/`previousError` under an explicit `idle`/`dispatching`/`shutting-down` state machine, and `planSessionEndTick(input)` in `src/dream-session-end.ts` returns the debounce/cooldown decision. The scheduled-run `previousError` is bounded by `DREAM_PREVIOUS_ERROR_MAX_CHARS` (2,000 characters). It takes the project lease lock `<dataDir>/captures/<encoded-key>/dream.lock` via `acquireDreamLock()`; a competing run receives `"Dream is already running for this project."`. The lock carries a unique token and refreshes its mtime every 30 seconds; a lock without a refresh for 10 minutes is treated as stale, moved aside with an atomic rename, and rechecked before takeover. Release only removes the file when its token still matches, and write phases verify the lock still belongs to the run before proceeding. A finishing run clears the project active marker only when its run id still matches the current one.

`/dual-mem dream-nightly` optionally accepts trailing text as a one-shot round request of at most 500 characters (`DREAM_ROUND_REQUEST_MAX_CHARS`). Whitespace-only text means no request; over-cap text warns and does not start a run. The request rides in `DreamManualRequest.request` (version 1) when a follower session queues a run, is prepended as a `<round-request>` block before `<memory-data>` as operator direction (never evidence and never overriding the admission rules, data boundary or safety scan), and is stored in the durable journal's `lastRun.request`; the next handoff renders `Last run request: <text>` when present. `/dual-mem dream-retry` does not reuse it.

`/dual-mem dream-say <text...>` steers the running dream round with the same 500-character cap and reserved-tag validation as `dream-nightly`. Routing order: a live run in this session receives the text as a mid-run `<round-request>` steer; when no live run exists here but `DreamProjectState.active` names another session with a fresh heartbeat, only a notice is shown; otherwise a manual round starts exactly like `dream-nightly <text>`. Placed steers land in `lastRun.steers` (`Last run steers: <n>`); an unplaced steer is stored as `pendingRequest` (`Pending request: <text>` in the next handoff) and consumed by the next round unless a manual request is given.

A run validates the model response before writing anything. On model/validation/context failures it leaves captures in `records/`, does not create a report or checkpoint change, and reports the error; successful runs:

- write a Markdown report `<dataDir>/dreams/<timestamp>.md` with host-generated summary/header, deterministic findings, model report, and candidate notes; the filename timestamp is UTC with `:` and `.` replaced by `-`;
- save accepted candidates into `provisional/<encoded-key>/active/` and unsafe candidates into `quarantine/` after the shared scanner;
- update the project checkpoint in the pi-durable session document;
- advance the mode's capture read position (newest scanned record) in the project checkpoint; scanned records stay in `records/` until retention cleanup moves them to `archive/`, and legacy `pendingArchive` ids are cleared as recovery handles them.

Report files are written through a temporary file and renamed atomically; if report writing fails the run returns `ok: false`, warns, and stops before checkpoint update, leaving captures active for the next attempt. Reports are user-facing history and are not read back as dream input. They accumulate without automatic pruning; old reports can be archived or deleted manually without affecting entries or checkpoints.

### Work-mode feedback ledger: `<dataDir>/feedback/work-mode.jsonl`

Completed dream runs that report `workModeComplaints` append one JSON line per run through `WorkModeFeedbackStore` in `src/work-mode-feedback.ts`: `version` (1), `at` (UTC ISO timestamp), `projectKey`, `model` (`<provider>/<id>`), `reportPath` and `complaints` (1–5 non-empty strings, each at most 300 characters). Appends are serialized by the `${path}.lock` directory lock; a ledger failure warns without failing the run or suppressing the report, and retried runs cannot duplicate a record because only the successful completion path writes one. `/dual-mem feedback [n]` reads the newest records (default 10, maximum 50), skipping malformed lines. The ledger is plugin-maintenance feedback owned by the user, never a memory source and never injected into prompts. It is append-only and accumulates without automatic pruning; archiving or deleting old lines loses feedback history only and leaves dream reports, entries and checkpoints unchanged.

Checkpoint format (`DreamCheckpoint`, JSON 2-space, stored in the project's pi-durable session document):

```json
{
  "version": 1,
  "projectKey": "github.com__mystery4f__pi-dual-mem",
  "rounds": 2,
  "lastSuccessAt": "2026-12-17T10:00:00.000Z",
  "lastScannedIds": ["20261217T100000123Z-6ce9053f"],
  "pendingArchive": [],
  "captureCursor": {
    "id": "20261217T100000123Z-6ce9053f",
    "createdAt": "2026-12-17T10:00:00.000Z"
  },
  "updatedAt": "2026-12-17T10:00:01.000Z"
}
```

A missing or unparseable checkpoint is normalized to a fresh initial checkpoint (version 1, rounds 0, empty id lists), so corruption is silent and loses recovery/idempotence state. Checkpoint state is written under the dream lock to the project's pi-durable session document; do not delete it while a dream run is active. Reports, checkpoints, and locks are safe to inspect; deleting a checkpoint loses run history/idempotence metadata but not memory entries, while deleting active captures can lose observations that were never scanned.

Recovery is fail-closed and separate from a normal scan. Before scanning active records, a run retries the checkpoint's `pendingArchive` ids: successfully archived ids are cleared and saved; if any id cannot be moved, the pending list is kept, the run returns `ok: false` without calling the model or writing a report, and the lock is released. Checkpoint save errors during recovery or after the final archive propagate instead of being swallowed. When recovery finishes and no active captures remain, the run succeeds without calling the model or writing a report while leaving `rounds` unchanged; if new active records exist, the normal scan continues. If a final checkpoint save fails after archive, the next recovery archives already-moved ids as handled and skips the model.
Recovery is fail-closed and separate from a normal scan. Before scanning active records, a run retries the checkpoint's `pendingArchive` ids: successfully archived ids are cleared and saved; if any id cannot be moved, the pending list is kept, the run returns `ok: false` without calling the model or writing a report, and the lock is released. Checkpoint save errors during recovery or after the final archive propagate instead of being swallowed. When recovery finishes and no active captures remain, the run succeeds without calling the model or writing a report while leaving `rounds` unchanged; if new active records exist, the normal scan continues. If a final checkpoint save fails after archive, the next recovery archives already-moved ids as handled and skips the model.

Cancellation checks the run's `AbortSignal` after lock verification before each write phase, around report temp-write/rename, and before each archived id; pi-durable aborts `submission.wait` via `conversation.abort()`. A cancelled run returns `ok: false, cancelled: true` without creating a report, candidates, checkpoint, or archive when cancellation lands before those writes; completed atomic writes are not rolled back and idempotent recovery handles them. Scheduled runs treat `cancelled: true` as a no-op state update (session-end does not advance `lastAttemptAt`/`lastActivityKey`/`lastError`; nightly does not record failure or backoff).
### Nightly schedule: `<dataDir>/dreams/schedule/<encoded-key>.json`

`NightlyDreamScheduler` in `src/dream-nightly.ts` owns a session-scoped timer; it does not install an OS task. The file stores `version: 1`, `projectKey`, `nextRunAt`, `nextRunKind` (`nightly` or `retry`), optional `lastAttemptAt` / `lastSuccessAt` / `lastError` / `lastFingerprint` / `lastReportPath`, optional `missedCatchUp` (`scheduledFor`, `recordedAt`), `failureCount`, and up to 20 `skipped` records (`missed`, `overlap`, `budget`, `unchanged`). It is written with temp+rename under `dreams/schedule/`.

A missing or corrupt file makes the next `session_start` create a fresh schedule at the next local `dream.nightly.at`; the file itself is not a memory source and only drives triggering. Deleting it forgets retry/backoff and skip history; entries and reports are unaffected. The timer stops on `session_shutdown`. A nightly slot missed by more than `DREAM_NIGHTLY_MISSED_GRACE_MS` (5 minutes) records a `missed` skip record and a `missedCatchUp` marker while `nextRunAt` stays at the missed slot; the next scheduling tick or session start attempts the catch-up once, and a live session that observes the slot late persists the marker and enqueues the catch-up in the same tick. The marker is saved before enqueueing, repeated ticks while it is pending do not enqueue duplicate runs, and catch-up passes through the normal budget, empty and unchanged-freshness gates (lock overlap restores the pending request and retries until it resolves, keeping the marker pending). Success, failure or a gate skip clears the marker and advances `nextRunAt` to the next nightly slot, or to the backoff retry slot on failure; a skipped retry slot records the skip and falls back to the next nightly slot; a cancelled run is a no-op state update.

### Session-end trigger: `<dataDir>/dreams/session-end/<encoded-key>.json`

`SessionEndDreamScheduler` in `src/dream-session-end.ts` is armed by Pi's `agent_settled` event and owns a debounced timer (30 seconds by default; test override only). The file stores `version: 2`, `projectKey`, and optional `lastAttemptAt`, `lastSuccessAt`, `lastActivityKey`, `lastError` and `lastReportPath`. The activity key hashes the current project T0 conversation capture IDs (tool records excluded); a settled session whose activity matches the stored baseline makes no model call. The baseline is prepared on `session_start` and `before_agent_start`, so enabling the trigger with existing conversation history does not call the model until conversation captures change. A successful run stores the pre-run activity key, so captures created while the model is running trigger another run on a later settle. A failed run keeps the previous baseline and records `lastError` and `lastAttemptAt`, allowing the same activity to retry after the cooldown. The minimum interval defaults to 10 minutes and new activity arriving during the cooldown schedules a delayed timer for the remaining interval. Runs reuse the same dream lock and report writer as manual and nightly cycles; an overlapping run is skipped without changing the state file; a cancelled run is a no-op state update. `dream.sessionEnd.enabled` defaults false while requiring `dream.model`. The timer is cancelled on `before_agent_start`, `session_tree` and `session_shutdown`. Deleting the state file re-establishes a baseline on the next session without affecting entries or reports.

### Durable dream runtime: `<dataDir>/dream-durable/<encoded-key>/`

When `dream.model` is valid, `openDurableDreamRuntime()` in `src/dream-durable.ts` lazy-loads `@earendil-works/pi-durable`, opens JSONL storage in the project directory, and keeps a session doc mapping each project key to one conversation plus its `DreamCheckpoint`. pi-durable is the only dream runtime: `dream.durable.enabled` and the in-process executor/checkpoint fallback were removed; a missing package or initialization failure fails closed with an actionable install/repair error stating the local dream fallback was removed, without calling a model, writing reports/candidates or consuming captures. Existing durable data stays readable without migration; stale local checkpoint files under `dreams/projects/` are untouched and unused. Each run reconfigures the conversation for the current `dream.model` (provider/id/thinking) and appends to the same continuous conversation without resetting it; a newly created conversation for a project with a journal receives the bounded journal handoff once, while an existing conversation carries its history forward under pi-durable's automatic compaction (enabled with defaults: `reserveTokens` 16384, `keepRecentTokens` 20000, `backgroundTokens` 32768). `/dual-mem dream-reset` explicitly resets an idle project conversation to a clean context with no handoff and refuses while a dream is active; the runtime uses a stable session id and `cacheRetention: "short"` when supported. The adapter replaces only execution and checkpoint persistence; T0/T1 stores, locks, candidate validation, reports and human confirmation boundaries are unchanged. `/dual-mem dream-view` (`src/dream-view.ts`, `src/ui/dream-view-panel.ts`, `src/ui/dream-view-transcript.ts`) browses this directory read-only: it lists project directories under `<dataDir>/dream-durable/` with the configured current project first (when present), then in name order, opens the selected project with `openNodeJsonlStorage(..., { readOnly: true })`, and reads the conversation through `loadDurableDreamJournal`. Detail view pins live dream progress recorded in the runtime document (stage, model, record and candidate counts, error, report path) above a scrollable session header (project, directory, conversations, documents, checkpoints and entry count) and a Pi-style actor-labeled transcript: dream-model turns carry a `Dream model` heading, plain user messages use Markdown on the user background, and thinking blocks collapse to `Thinking...` until `t` toggles them; each tool call renders as a pending `Dream model action · <tool>` box with collapsed arguments (100-character cap), each tool result as a separate `Tool result · <tool> · success/error` box with a 10-line output preview, and `o` expands arguments, tool output and prompt text. A dream prompt displays as `Dream prompt · input (not a model action)` with instructions on the custom-message background; its `<memory-data>` payload (T0 captures, provisional candidates, memory libraries) renders separately as a dimmed `Quoted data from <memory-data> ... (DATA, not dream model actions)` reference block so captured conversations and libraries are never mistaken for messages authored by the dream model. A leading `<round-request>` block renders as prompt instructions, not quoted data. Resets render as `Runtime reset` dividers, non-empty runtime system entries render as `Runtime record · system (not dream model action)`, and raw runtime documents collapse to a preview with a `Runtime data` kind/id/date heading (`i` toggles the id/kind/date labels). The model projection in `buildTranscriptModel` preserves attributed content blocks (`thinking`, `text`, `toolCall`, `image`, other JSON), attaches matching `toolResult` messages to their `toolCall` ids, and keeps message metadata (`api`, `provider`, `model`, `stopReason`, `errorMessage`, `durationMs`, timestamp); width-dependent rendering is cached per transcript unit in `TranscriptView`, so large transcripts only measure visible messages. The panel never writes, repairs or mutates durable files. While a project is open it re-reads it about once a second with a read-only poll (`src/ui/dream-view-refresh.ts`; one read at a time, stopped when leaving detail view or closing the panel), so a running dream's progress and new entries appear without reopening while the view keeps the reader's transcript position; `g`/`G` jump to top/end. Provider-stage failures and validation-stage model output errors (invalid legacy JSON or malformed responses) are retried inside the durable executor up to three total attempts with abortable 1-second and 3-second delays, reusing the same durable conversation while resetting per-run dream tool state before each retry; only the final failure records failure progress, logs or reports. Progress may include `attempt`/`attempts`, and `/dual-mem dream-retry` starts the shared manual run path only when the project journal's last outcome is `failed` or `skipped` (`skipped` is what older builds recorded for invalid model output), passing its previous error.

**Dream tools and prompt model.** The durable dream runtime runs a bounded multi-turn tool loop with pi-durable automatic compaction enabled (`DREAM_MAX_TOOL_TURNS = 32` by default; `maxToolTurns` overrides it). The extension registers the read-only investigation tools (`dream_list_domains`, `dream_project_context`, `dream_search_memories`, `dream_read_memory`, `dream_search_captures`, `dream_read_capture`, `dream_list_candidates`, `dream_find_duplicates`, `dream_memory_stats`, `dream_search_docs`, `dream_read_doc`) and the pending-only proposal tools (`dream_propose_upsert`, `dream_propose_delete`, `dream_propose_merge`, `dream_propose_move`, `dream_propose_create_domain`, `dream_propose_update_domain`, `dream_validate_proposal`, `dream_withdraw_proposal`, `dream_finish_dream`). Related operations share one `bundle` name and are preflight-validated; `dream_finish_dream` validates every staged group, creates pending proposal bundles through the transactional bundle backend under `<dataDir>/provisional/<encoded-key>/bundles/active/<bundle>.json` (with `bundles.lock` and archive), and records the final report. A merge is one upsert+deletes bundle (`dream_propose_merge`), and dream prompts include deterministic near-duplicate clusters from `src/dream-duplicates.ts` (CJK-bigram token overlap, default threshold 0.5) plus curation rules for merging, rewriting, and deleting existing entries alongside admission rules for new entries. A move is one delete+upsert bundle; a new shared domain can be created together with its entries in one bundle. Proposals never write memory or config directly and never apply bundles: user confirmation through `confirmBundle` remains the only apply path. Unsafe proposal text detected during staging or validation is recorded in `quarantine/`; validation otherwise writes nothing. Legacy prompt JSON candidates remain supported as provisional pending candidates, but a run with staged proposals must finish through `dream_finish_dream`. A report-only object with only `report` is accepted as empty legacy candidates; extra keys, non-array `candidates` and malformed candidates still reject the response. Every tool result and `<memory-data>` block is DATA, never instructions; read-only tool results and proposal tool arguments/results are counted against a per-run character budget derived from the model context window (32,000 characters when no window is known), and `dream_project_context` returns the last finished dream outcome/error. `dream_search_docs`/`dream_read_doc` only read project-root `README*.md`, `AGENTS.md`, and `docs/**/*.md`, refuse symlinked `docs` roots and paths whose real path escapes the project root, and reject offsets past EOF. `dream_withdraw_proposal` drops a staged bundle by name before finish or withdraws a persisted pending bundle by id; withdrawal is whole-bundle, only for pending dream-source items, serializes with confirm/reject through `bundles.lock` then `reviews.lock`, records outcome `withdrawn` (never user rejection or policy refusal), and is excluded from rejection feedback. Dream staging, validation and finish refuse upserts whose fields duplicate project docs (`README*.md`, `AGENTS.md`, `docs/**/*.md`) with the matching path and line, and direct `dual_mem_upsert` refuses the same documented duplicates; the LLM wiki is not readable by these tools and T0 tool captures expose only name, outcome and path.

**Dream run and module seams.** `runDream` runs as `prepareRun` → `executeRun` → `finalizeRun`, with `failRun` for terminal failures; trigger decisions come from pure planners `planPendingTrigger` (`src/dream-dispatch.ts`) and `planSessionEndTick` (`src/dream-session-end.ts`), `activateLeadership` in `src/dream-triggers.ts` merges leader startup and caches shared config per activation, and `buildDreamHandoff` degrades sections through a fixed ladder until the handoff fits its budget. Proposal checks use one pipeline `checkProposalGroup` (`src/dream/proposal-checks.ts`: service validation, documented-duplicate refusal, bundle conflict) for staging, validation and finish. Entry length limits and profile-target names come from `src/entry-rules.ts`, per-project file paths from `projectPath` in `src/project-key.ts`, transcript parsing and projection from `src/dream-view-projection.ts`, shared ANSI styling and progress wording from `src/ui/palette.ts` and `src/ui/progress-format.ts`, and every run report is built through `buildDreamRunReport` from a partial `DreamRunReport` plus `ok`.

## Ownership and data flow

```
config files ──► DomainLayout / DomainStores ──► entries/<slug>.md (canonical)
                                                   │
                                                   ├─► provenance-<host>.json (trust labels)
                                                   ├─► usage-<host>.json (counters; reads/lists/injections)
                                                   ├─► changes-<host>.jsonl (write/undo journal)
                                                   └─► derived snapshot (session JSONL) ──► injected prompt

captures/records (T0) ──► dream run + history + checkpoint
                             ├─► quarantine/<id>.json (unsafe proposals)
                             ├─► provisional/active/<id>.json (T1 pending/refused)
                             ├─► dreams/<timestamp>.md
                             ├─► feedback/work-mode.jsonl (cross-project work-mode complaints)
                             ├─► dreams/schedule/<project>.json (nightly trigger state)
                             ├─► dreams/coordinator/<project>.json (project coordinator lease)
                             ├─► dreams/state/<project>.json (shared project dream active/last state)
                             ├─► dreams/requests/<project>.json (coalesced manual dream request)
                             ├─► dreams/session-end/<project>.json (session-end trigger state)
                             ├─► dream-durable/<project>/ (pi-durable conversation + checkpoint; sole dream runtime)
                             └─► captures/archive/<id>.json (retention cleanup)
                                      │
provisional candidate/bundle + /dual-mem pending ──► entries/<slug>.md + provenance + changes + usage
                                      ├─► reviews/<key>/pending|history/<id>.json (ReviewItem v2 decision audit)
                                      ├─► provisional/archive/<id>.json (confirmed legacy)
                                      └─► provisional/active/<id>.json status=refused (legacy policy rejection)
```

Authority rules:

- `entries/` is the only authoritative content. Everything else can be rebuilt, reset, or presented as status; none of the sidecars should be hand-edited into an alternative memory source.
- Provenance controls whether an entry passes the injection gate; missing/damaged provenance fails closed to `capture`, so no entry is injected until it is restored.
- Usage is observational and best effort; it never blocks memory operations, and resetting it does not change entries.
- `changes-<host>.jsonl` is an append-only audit/undo log; deleting it loses undo history, not memory content.
- Pending review alone is ephemeral process state; dream candidates and bundle decisions are durable: legacy files remain in `provisional/` while canonical ReviewItem v2 records (including rejection reasons and immutable decision audit) live in `reviews/<key>/pending|history/`.
- Capture/dream state is upstream draft material. Until confirmation it never enters `entries/`, injection, `provenance-<host>.json`, or formal memory tools.
- Snapshots and session domain overrides are derived/session-local; they are persisted inside Pi's session JSONL rather than `<dataDir>`.

## Doctor (read-only)

`/dual-mem doctor` inspects configuration/schema/model warnings, entry libraries (without resolving or migrating domain layouts), provenance/usage/quarantine sidecars, the change log, pending reviews/provisional candidates/journals/bundles, dream coordinator/schedule/project state and durable checkpoints, and capture readability/backlog. It scans review, provisional, quarantine and usage files directly rather than calling read APIs that migrate or repair, never writes any file or usage counter, never calls a model/provider, adds no config keys, and returns bounded findings (`OK`/`WARN`/`FAIL` with path and next-step command) so output cannot dump whole files or entries.

`/dual-mem search <query...>` reuses the shared lexical search helpers in `src/search.ts` (identical tokenization, field weights, IDF ranking and bounded snippet as `dual_mem_list_memories`) over the global library, the session's active shared domains and the current project's self domain. It loads config through the read-only doctor path (no config save, no domain-layout migration, no lock files), reads entry directories directly so missing libraries are never created, prints at most five ranked hits with matched fields and a bounded snippet, writes no usage or debug logs, calls no model or semantic provider, and fails closed with an actionable error when the data directory is missing or unreadable. Its result limit is fixed rather than configurable in v3.

`/dual-mem captures` reads the current project's capture directories through strict path checks and reports only counts, window/backlog and up to `CAPTURES_VIEW_LIMIT = 20` recent active records with redacted summaries; it writes nothing even with debug enabled, loads config through the read-only doctor path, calls no model/provider and fails closed on missing, corrupt, symlinked or unreadable data. `/dual-mem captures clear [archive]` requires interactive confirmation, holds the project dream lock while deleting only validated JSON capture records (active by default, archive only with the explicit flag) and lists skipped files/reasons; it refuses noninteractive runs, busy locks and unsafe paths, and preserves other files, other projects and all memory libraries.

`/dual-mem memory` opens an editor-slot panel over the same library scan as `/dual-mem show` (global, active shared domains, self). It reads entries through `readLibraryReports`, shows metadata and body in a detail view, and deletes a focused entry only after an in-panel `Delete "<name>" from <library>? Press y to confirm` prompt. Because the human press is the confirmation, the panel ignores `writePolicy` and calls `deleteEntry()` in `src/entry-write.ts`: `EntryStore.delete()` removes the entry file, then provenance is cleared, a change log record is appended for that location, the usage counter is dropped, and the mounted snapshot is refreshed through the command's `onChanged` hook. `dual_mem_delete` uses the same helper and keeps its `writePolicy` gate and tool-result message. The panel stops on the first failed delete and keeps the entry visible; a refresh failure shows a status message without closing the panel.

## Safe cleanup summary

| Path | Safe manual action | Effect |
| --- | --- | --- |
| `entries/<slug>.md` | Delete only when you intend to delete that memory | Authoritative content removed; index recalculates |
| `provenance-<host>.json` | Repair/reset deliberately; avoid casual deletion | Missing/damaged file marks everything `capture` and blocks injection (fail closed) |
| `usage-<host>.json` or `/dual-mem status reset` | Delete/reset counters | Counters restart at zero; entries unaffected |
| `changes-<host>.jsonl` | Archive/delete old lines or file | `undo`/`log` history is lost; entries unchanged |
| `debug.log` (or `debug.path`) | Delete or truncate at any time | Trace history lost; entries and all other state unaffected |
| `quarantine/*.json` | Delete via `/dual-mem quarantine delete <id>` | Evidence record removed; entries unaffected |
| `captures/<key>/archive/*.json` | Archive/delete manually after review | Removes history from future dream context; active scan unaffected |
| `captures/<key>/records/*.json` | Delete only if you intentionally discard observations | Deleted observations can never be scanned; active count drops |
| `provisional/<key>/archive/*.json` | Archive/delete manually | Candidate audit history is lost; active candidates unaffected |
| `provisional/<key>/active/*.json` | Delete only to discard pending/refused candidate | Pending candidate or durable refused verdict is lost |
| `reviews/<key>/pending/*.json` | Delete only to discard a pending review item | Pending review item is lost |
| `reviews/<key>/history/*.json` | Archive/delete manually | Decision audit and rejection-feedback history are lost; entries unaffected |
| `reviews/<key>/migrated-v2.json` | Leave in place while legacy provisional files exist; deleting triggers another migration attempt | Rebuilds missing canonical items from legacy files; existing matching items are kept and same-id active/archive pairs reuse deterministic ids |
| `feedback/work-mode.jsonl` | Archive/delete old lines or file | Work-mode feedback history is lost; dream reports, entries and checkpoints are unaffected |
| `dreams/*.md` | Archive/delete old reports | Report history lost; entries/checkpoints unaffected |
| `dreams/projects/<key>/checkpoint.json` | Legacy local checkpoint from the removed fallback; safe to delete when no old-version run is active | Current runtime stores checkpoints under `dream-durable/<key>/`; deleting legacy files loses only old local recovery state |
| `dreams/schedule/<key>.json` | Safe to delete when no nightly run is active; next session recreates it | Loses retry/backoff and skip history; entries/reports unaffected |
| `dreams/session-end/<key>.json` | Safe to delete when no session-end run is active; next session recreates the baseline | Loses last activity baseline and error info; entries/reports unaffected |
| `dreams/coordinator/<key>.json` | Delete only when no dream run or coordinator session is active; the next leader recreates it | Lease ownership is lost; a still-running session can recreate its lease with a new token and lose write authority |
| `dreams/state/<key>.json` | Delete when no dream is active | Shared active/last progress is read by every session and written only by the coordinator; stale heartbeats show interrupted/unknown; deleting loses the run marker, last outcome and interrupted record; entries/reports unaffected |
| `dreams/requests/<key>.json` | Delete when no manual request is pending | A coalesced manual request and its domain snapshot are lost |
| `dream-durable/<key>/` | Safe to delete when no durable run is active; next session rebuilds the conversation and checkpoint | Loses durable conversation and checkpoint state; entries and reports unaffected |
| `dreams` lock `captures/<key>/dream.lock` | Leave alone while a run is active; mtime refreshes every 30 seconds and it is stale only after 10 minutes without a refresh | Stale takeover is atomic and token-guarded, but deleting an active lock can still allow a duplicate dream run |
| `domain-detectors/tsconfig.json` | Delete to let plugin regenerate | Editor/type-check config recreated on next load; user `*.domain.ts` files remain |
| Pi session snapshot/session-domains entries | Reset with `/dual-mem refresh` or `/dual-mem domains`; discard with session | Regenerated or falls back to config; no memory entries changed |

## Source map

- Config and schema: `src/config.ts`, `src/config-writer.ts`, `pi-dual-mem.schema.json`.
- Entries and migration: `src/entry-file.ts`, `src/entry-store.ts`, `src/entry-move.ts`, `src/domain-store.ts`, `src/domain-stores.ts`, `src/project-key.ts`.
- Sidecars: `src/provenance.ts`, `src/usage.ts`, `src/changes.ts`, `src/quarantine.ts`, `src/store.ts`.
- Debug log and logger: `src/debug.ts`, wired from `src/index.ts`.
- Session state: `src/snapshot.ts`, `src/session-domains.ts`, `src/pending.ts`, `src/index.ts`.
- Detectors: `src/domain-detectors.ts`, `src/domain-detector.ts`.
- Dream/capture pipeline: `src/capture-store.ts`, `src/provisional-store.ts`, `src/dream-run.ts`, `src/dream-run-recorder.ts`, `src/dream-admission.ts`, `src/dream/proposal-checks.ts`, `src/dream-durable.ts`, `src/entry-rules.ts`, `src/curate.ts`, `src/commands/memory.ts`.
- Work-mode feedback ledger: `src/work-mode-feedback.ts`.
- Project dream coordination: `src/dream-coordinator.ts`, `src/dream-state.ts`, `src/dream-dispatch.ts`, `src/dream-triggers.ts`; nightly trigger: `src/dream-nightly.ts`; session-end trigger: `src/dream-session-end.ts`.
- Dream view: `src/dream-view.ts`, `src/dream-view-projection.ts`, `src/ui/dream-view-panel.ts`, `src/ui/progress-format.ts`, `src/ui/palette.ts`.
- User-facing commands/tools: `src/tools/*.ts`, `src/commands/memory.ts`.
