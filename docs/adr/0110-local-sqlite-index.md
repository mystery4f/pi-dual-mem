# ADR-0110 — Local SQLite FTS5 search index

## Background

Markdown files in the synced data directory are the source of truth, and every token settlement scan read all entries into memory to rank them. The product direction forbids putting a derived index into the Syncthing directory, because sync conflicts on a binary cache would corrupt state or create noise.

## Decision

- `src/local-index.ts` stores the index in the OS cache directory (`${XDG_CACHE_HOME:-~/.cache}/pi-dual-mem` on POSIX, `%LOCALAPPDATA%\pi-dual-mem` on Windows), named `index/<sha256(realpath(dataDir)) first 16>.sqlite`. It never writes under `dataDir`.
- The database uses `node:sqlite` with `journal_mode=WAL` and `synchronous=NORMAL`; it records `schema_version` and `source_root` in a `meta` table. A missing, unreadable, version-mismatched or corrupt file is deleted and rebuilt.
- `entries` keeps `id`, `library`, `domain`, `scope`, `name`, `description`, `body`, `path`, `content_hash` and `updated_at`; `entries_fts` is an external-content FTS5 table with insert/delete/update triggers. `sync()` hashes each entry and only adds/updates/removes changed rows.
- `searchMemories` in `src/memory-search.ts` syncs entries, queries the index, filters lexical candidates by the hits, and always reads the true entry from the store before returning it. Ranking remains the lexical score. Any index error or unavailable `node:sqlite` falls back to the existing in-memory lexical search.
- `*.sync-conflict-*` copies are not read by `EntryStore` and therefore never enter the index. Embedding storage is optional and only kept locally.

## Rejected options

- **Index inside the data directory**: Syncthing would replicate it, creating binary conflicts and `.stignore` chores; the cache directory is invisible to Syncthing.
- **FTS ranking replacing lexical ranking**: lexical weights, snippets and CJK tokenization already form the public search semantics; using the index only as a candidate filter keeps results identical.
- **Hard failure when SQLite/FTS5 is missing**: older Node runtimes must still search; falling back to the lexical path keeps search usable and `doctor` can report the reason.

## Consequences

- Deleting or corrupting the index file is safe; the next search rebuilds it and results stay consistent.
- The index is a derived cache and never authoritative; changed Markdown is picked up on sync.
- Tests cover cache placement, incremental sync counts, corruption rebuild and deleted-file recreation.
