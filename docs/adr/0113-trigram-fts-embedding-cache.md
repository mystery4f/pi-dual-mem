# ADR-0113 — Trigram FTS, embedding cache and index doctor status

## Background

ADR-0110 added the local SQLite FTS5 index as a candidate filter in front of the lexical ranking. The first schema tokenized with the default unicode61 tokenizer, which splits CJK text poorly, so Chinese search terms stayed weak in the index. Semantic search re-embedded every entry on every query, and nothing could tell whether the index existed, how many entries it held, or why search had fallen back to in-memory lexical search.

## Decision

- `entries_fts` is created with `tokenize='trigram'` and the index schema version is bumped to `2`; an existing version-1 file is rebuilt.
- Terms with fewer than three characters are not sent to FTS5 (trigram cannot match them); they are matched with `lower(...) LIKE ? ESCAPE '\'` over `name`, `description` and `body`. Long terms keep the `bm25` FTS5 query. Hits from both paths are merged and `short`-term-only hits get score `0`.
- The database gains an `embeddings(content_hash, provider_sig, vector, updated_at)` table, keyed by the entry text hash and the semantic provider signature (`command` + `args` sha256). Semantic search reads cached vectors before calling the provider, embeds only the missing entries plus the query, and writes new vectors back best-effort; a corrupt or unreadable cached vector is ignored and re-embedded. A cache write failure never fails a search.
- `localIndexStatus(dataDir)` is a read-only probe that reports availability, entry count, `builtAt` (from `meta`), and the fallback reason (missing `node:sqlite`, FTS5 trigram unavailable, or not built yet). `doctor` prints it as an `index` finding and WARNs when search will fall back.
- `built_at` is recorded in `meta` on rebuild so the doctor output shows when the index was built.

## Rejected options

- **Keep the default tokenizer and rely on the lexical fallback for CJK**: the index would silently fail to act as a candidate filter for Chinese queries, which is the largest query class here.
- **Put embedding vectors in a separate file per provider**: a second cache file adds another Syncthing conflict family; the existing local database already sits outside the data directory (ADR-0110) and is the natural owner.
- **Embed every entry on every semantic search**: the provider call is the expensive path; hashing entry text and provider args makes repeated searches free at the index layer.
- **Drop short terms instead of LIKE-matching them**: a query of two Chinese characters would return nothing from the index; LIKE keeps recall acceptable without weakening long-term FTS ranking.

## Consequences

- The trigram tokenizer matches CJK substrings from three characters; short queries still work through the LIKE path.
- Semantic search only pays the provider for changed entries plus the query; vectors keyed to a different provider signature are never reused.
- `doctor` reports the index state and any fallback reason; deletion or corruption of the index file remains safe and triggers a rebuild.
- Tests: `test/unit/local-index.test.ts`, `test/unit/list-memories.test.ts`, `test/unit/memory-search.test.ts`.
