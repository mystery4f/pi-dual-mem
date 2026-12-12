---
name: pi-dual-mem
description: Inspect and maintain pi-dual-mem's two-layer long-term memory files. Triggers: pi-dual-mem, where are memories stored, MEMORY.md, edit memory manually, memory troubleshooting.
---

# pi-dual-mem maintenance

pi-dual-mem keeps long-term memory in two plain Markdown files: global memory is shared across projects, and project memory is isolated to one repository. The model reads and writes them through `dual_mem_upsert` / `dual_mem_delete` / `dual_mem_read`; users can also edit the files directly.

## File locations

The default root is `~/.pi/agent/dual-mem` (change it with `pi-dual-mem.dataDir`):

| Store | Default file |
| --- | --- |
| Global memory | `~/.pi/agent/dual-mem/global/MEMORY.md` |
| Project memory | `~/.pi/agent/dual-mem/projects/<project-key>/MEMORY.md` |

Each line is one entry: `- [category] content`. `category` must be one of `preference`, `architecture`, `decision`, `convention`, `gotcha`, `workflow`; one entry body is at most 500 characters and cannot contain a line break. Injection groups entries in that category order; invalid lines never enter the system prompt but stay in the file.

## Settings

Settings live under the `pi-dual-mem` object in pi's `settings.json`:

| Key | Default | Purpose |
| --- | --- | --- |
| `globalCharLimit` | `8000` | Total character limit for the global `MEMORY.md`; writes over the limit are rejected |
| `projectCharLimit` | `12000` | Character limit for one project's `MEMORY.md`; writes over the limit are rejected |
| `dataDir` | `<agentDir>/dual-mem` | Root directory for both stores; `~` expands to the user's home and `~/x` is `x` under home |

Invalid values never crash the plugin: at startup it warns about each invalid key and falls back to the default.

## How project keys are named

A project key comes from the current repository's git remotes. The plugin sorts remotes by name and takes the first usable URL:

- A URL is normalized to `host[:port]/path`, dropping credentials and a trailing `.git`, for example `github.com/owner/repo`.
- With no usable remote, the key is `local/<absolute path of the current directory>`; local-path remotes do not participate in naming.
- The normalized key is encoded into one safe directory name: path separators become `__`, characters forbidden by Windows and reserved device names are sanitized, and names over 200 bytes are truncated with a short hash suffix.

Different clones of the same remote share one project store; repositories with the same name but different remotes never mix.

## Troubleshooting order

- Start with `/memory status`: it shows both store paths, entry counts, character usage and percentages, backup paths, invalid lines, and how many entries the current session snapshot is behind disk.
- For a machine-readable full listing, run `node scripts/list-memories.mjs` in the plugin repository: it needs no build and prints every store's path, entry count and every description.
- File not found: check `dataDir` and the two default paths above; for a project file also check that the current directory's git remote matches the one used when the entry was written.
- Written entry not visible to the model: the current session uses a frozen snapshot, so this is expected; open a new session or compact, or run `/memory refresh` to refresh immediately. `dual_mem_read` can always read new entries from disk.
- Write rejected for capacity: `/memory status` shows current usage and limits; the plugin never auto-deletes or summarizes, so the user decides which entry to remove. The previous file is backed up at `MEMORY.md.bak`.
- Load failure: the error message includes `E_MEMORY_UNAVAILABLE` and the file path. Check directory write permission and that the file is UTF-8 without BOM; convert UTF-16 files first. `.bak` holds the content from before the last successful write.

## Manually fixing one entry

- Open the relevant `MEMORY.md` in an editor and find the `- [category] content` line to change.
- Replace the whole line with a new `- [category] content`; keep the category valid and the body on one line of at most 500 characters.
- After saving, run `/memory show` or `node scripts/list-memories.mjs` to confirm. New content enters the system prompt at the next session, compaction, or `/memory refresh`; `dual_mem_read` can read it immediately.
- Do not delete `MEMORY.md.bak`; it is the recovery point if the next write fails.
