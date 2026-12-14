---
name: pi-dual-mem
description: "Inspect and maintain pi-dual-mem's two-layer long-term memory files — triggers: pi-dual-mem, where are memories stored, MEMORY.md, project memory details, notes, edit memory manually, memory troubleshooting, migrate legacy memory, import-legacy, memory section missing from the model's prompt, probe-wire, probe-load."
metadata:
  author: mystery4f
  version: "1.4"
created: 2026-12-12T23:57
updated: 2026-12-14T02:02
---

# pi-dual-mem maintenance

pi-dual-mem keeps long-term memory in two plain Markdown files: global memory is shared across projects, and project memory is isolated to one repository. The model reads and writes them through `dual_mem_upsert` / `dual_mem_delete` / `dual_mem_read` / `dual_mem_move`; users can also edit the files directly.

## File locations

The default root is `~/.pi/agent/dual-mem` (change it with `pi-dual-mem.dataDir`):

| Store | Default file |
| --- | --- |
| Global memory | `~/.pi/agent/dual-mem/global/MEMORY.md` |
| Project memory | `~/.pi/agent/dual-mem/projects/<project-key>/MEMORY.md` |

Each line is one entry: `- [category] content`. `category` must be one of `preference`, `architecture`, `decision`, `convention`, `gotcha`, `workflow`; one entry body is at most 500 characters and cannot contain a line break. Injection groups entries in that category order; invalid lines never enter the system prompt but stay in the file.

## Project memory details

Project memory entries are summaries. Keep each entry to the overview: what is true, where it lives, or what to do next.

Write a note when the memory has supporting detail worth keeping — commands, logs, tables, long lists, step-by-step procedures, or a diagnosis trail. A simple fact stays in the entry; do not create a note just to shorten an entry that fits, and do not create one for every memory. The 500-character limit is a storage limit, not a trigger for creating a note.

Resolve the project memory directory from the `Project memory (<path>)` header of `dual_mem_read`. The note path is `<project memory dir>/notes/<slug>.md`. In `MEMORY.md`, end the entry with the relative path `notes/<slug>.md`; never use an absolute path, a home directory, or a `[[...]]` link.

Use lowercase kebab-case ASCII for `<slug>`. One note per entry. If one entry needs several notes, create `notes/<slug>-index.md` and link that.

The note is plain Markdown: one `#` title, then the detail. UTF-8, LF, no frontmatter. Write it in the same language as the memory entry. Do not store secrets, tokens, credentials, private URLs, or customer data.

The plugin does not parse, back up, or lock notes. Deleting a memory entry keeps its note. A missing note is reported; do not rewrite the entry or create a replacement silently. Notes live in the project memory directory; they are local files, not committed or synced, and they are not injected or counted toward the 12,000-character project limit.

## Settings

Settings live under the `pi-dual-mem` object in pi's `settings.json`:

| Key | Default | Purpose |
| --- | --- | --- |
| `indexCharLimit` | `12000` | Character budget for the injected index lines; over-budget domains drop their oldest entries first (never the global or self domain) |
| `injectionCharLimit` | `30000` | Character budget for the injected memory sections in the system prompt |
| `entryBodyCharLimit` | `4000` | Body limit for one entry file; writes over the limit are rejected |
| `descriptionCharLimit` | `200` | Description limit for one entry; writes over the limit are rejected |
| `writePolicy` | `{ "global": "auto", "project": "auto" }` | Per-scope write policy: `auto` writes immediately, `confirm` returns a pending id until `/dual-mem confirm <id>`, `off` rejects writes |
| `projectKey` | derived from git | Manual project key override; applies to the current settings scope |
| `projectAliases` | `{}` | Maps a derived project key to another key, so several remotes can share one store |
| `dataDir` | `<agentDir>/dual-mem` | Root directory for both stores; `~` expands to the user's home and `~/x` is `x` under home |

Invalid values never crash the plugin: at startup it warns about each invalid key and falls back to the default.

## How project keys are named

A project key comes from the current repository's git remotes. The plugin sorts remotes by name and takes the first usable URL:

- A URL is normalized to `host[:port]/path`, dropping credentials and a trailing `.git`, for example `github.com/owner/repo`.
- With no usable remote, the key is `local/` plus the absolute path of the current directory without its leading separator, for example `local/home/me/proj` or `local/C:/work/repo`; local-path remotes do not participate in naming.
- The normalized key is encoded into one safe directory name: path separators become `__`, characters forbidden by Windows and reserved device names are sanitized, and names over 200 bytes are truncated with a short hash suffix.

A manual `projectKey` overrides the derived key; `projectAliases` maps a derived key to another key. The manual key wins when both apply, and an alias is applied once.

Different clones of the same remote share one project store; repositories with the same name but different remotes never mix.

## Migrating legacy project memory

The retired memory plugins kept one project store per repository. A machine that still has one migrates those project stores once. The global store is not migrated again per machine: it holds only facts that are true everywhere.

- Inventory without writing: `node scripts/import-legacy.mjs --projects-only`, run in the plugin repository. The report names every legacy project and the `projects/<directory>` the plugin reads for it. A git project lands under the key of the remote its clone has today; when that differs from the legacy name, confirm the key from a pi session in that clone with `/dual-mem status`.
- Read one project in full: `node scripts/import-legacy.mjs --projects-only --show <legacy name>` prints every entry's type, description and body.
- Decide entry by entry. Keep what is still true and useful in that repository: its architecture, decisions with their reason, conventions, gotchas and workflows. Drop logs — what happened on a date, commit ids, bugs a later version fixed, the state of one machine at one moment — and anything the repository's `AGENTS.md`, its ADRs or a skill already states. Check a path, a command or a setting against the checkout before keeping it.
- Write what you kept with `dual_mem_upsert` from a pi session started in that project directory, one entry per call: at most 500 characters and one of the six categories. The plugin resolves the key itself, so nothing lands in a directory it never reads.
- `--projects-only --write` imports every entry that fits unchanged, with the category mapped from the legacy type (`user` and `feedback` → `preference`, `project` and `reference` → `architecture`, unknown types are listed and skipped). Use it only when the raw entries are good enough.
- Leave the legacy directory in place until the new store has been read back with `/dual-mem show project` or `node scripts/list-memories.mjs`; the scripts never write to it.

## Troubleshooting order

- Start with `/dual-mem status`: it shows both store paths, entry counts, character usage and percentages, backup paths, invalid lines, and how many entries the current session snapshot is behind disk.
- Inspect recent writes with `/dual-mem log [n]`; undo the latest one with `/dual-mem undo`. The append-only log is `changes.jsonl` under `dataDir`, and an undo appends its own record instead of deleting history.
- Entry timestamps live in `MEMORY.md.dates.json` next to each store; `/dual-mem show` prints the recorded and updated timestamps, and shows an unknown marker for an entry written by hand without a sidecar record. The sidecar does not count toward the character limits.
- A `confirm` write is only pending in the current process; after a restart its id no longer exists and the write must be issued again.
- For a machine-readable full listing, run `node scripts/list-memories.mjs` in the plugin repository: it needs no build and prints every store's path, entry count and every description.
- File not found: check `dataDir` and the two default paths above; for a project file also check that the current directory's git remote matches the one used when the entry was written.
- Written entry not visible to the model: the current session uses a frozen snapshot, so this is expected; open a new session or compact, or run `/dual-mem refresh` to refresh immediately. `dual_mem_read` can always read new entries from disk.
- Write rejected for capacity: `/dual-mem status` shows current usage and limits; the plugin never auto-deletes or summarizes, so the user decides which entry to remove. The previous file is backed up at `MEMORY.md.bak`.
- Load failure: the error message includes `E_MEMORY_UNAVAILABLE` and the file path. Check directory write permission and that the file is UTF-8 without BOM; convert UTF-16 files first. `.bak` holds the content from before the last successful write.
- Rules or entries missing from the model's prompt while `/dual-mem status` looks healthy: prove it on the wire instead of reading code. `npm run probe:load` loads this package through pi's real loader and exits non-zero when the extension was dropped; the unit tests run against a fake pi and cannot see that. `npm run probe:wire -- <label> <package name>...` loads the named installed packages in `settings.json` order, sends two prompts to a local stub instead of a model, and prints the top-level tags of each request (bodies saved under `.tmp/wire/`). An extension earlier in the package order that returns `{ systemPrompt }` makes pi drop every section written after it, and only this probe shows it. `npm run probe:scan -- <session.jsonl> [last]` lists what a recorded session actually carried.

## Manually fixing one entry

- Open the relevant `MEMORY.md` in an editor and find the `- [category] content` line to change.
- Replace the whole line with a new `- [category] content`; keep the category valid and the body on one line of at most 500 characters.
- After saving, run `/dual-mem show` or `node scripts/list-memories.mjs` to confirm. New content enters the system prompt at the next session, compaction, or `/dual-mem refresh`; `dual_mem_read` can read it immediately.
- Do not delete `MEMORY.md.bak`; it is the recovery point if the next write fails.
