# Semantic search (issue #21)

`dual_mem_list_memories` stays lexical by default. Set the `semantic.provider` field inside the `semantic` group in the user-level `<agentDir>/pi-dual-mem.json` to opt into local semantic search with zero model or network calls from the plugin:

```json
{
  "semantic": {
    "provider": {
      "command": "node",
      "args": ["/path/to/embed-provider.mjs"]
    }
  }
}
```

## Provider protocol

- The command runs with `execFile` (no shell), a 30-second timeout and an 8 MB output cap.
- Stdin: `{"texts":["<query>","<entry text>",...]}`. Stdout: a JSON array with one numeric vector per input text, all vectors the same non-zero length.
- Entry text is `name`, `description`, and body joined by newlines. Only a query with non-empty terms spawns the provider; the query and every entry after scope/domain/category filters are sent.
- A missing `command`, non-string `args`, or extra keys warn at startup and fall back to `semantic: { provider: null }`. Provider failures, timeouts, invalid JSON or invalid vectors warn `Semantic search unavailable: <reason>; falling back to lexical search.` and return lexical results. A query still succeeds with an empty result when no entries match; `isError: true` is reserved for when every requested library failed to load.

## Ranking and display

- Cosine similarity is compared with a fixed threshold of `0.35`; semantic-only hits appear with `match semantic`, and hits matched by both show `match <fields>,semantic`.
- Lexical hits sort ahead of semantic-only hits in `relevance` sort; within a group, a lexical score gets the cosine similarity as a small tie-break (`+ similarity × 0.1`), while semantic-only hits rank directly by similarity.
- No persistent vector cache or generated embedding files exist. Each query sends the current entry texts to the provider; changing entries needs no invalidation step.
- An absent or null provider means zero provider spawns and identical lexical behavior.

## Privacy and evaluation

- Storage and search stay local; the plugin itself performs no network requests and downloads no models. The configured provider receives raw entry text and the query, so choose a local provider if that matters. A remote embedding endpoint would receive the same text.
- Fresh holdout evaluation: `docs/eval-semantic.md` (`eval/retrieval/semantic-holdout.json`, 16 queries across Chinese, English, no-shared-word and mixed groups; lexical recall@5 0.438 vs semantic + lexical 1.000, no-shared recall 0.000 vs 1.000; tags generated once with `group/free-mini` low). Semantic search remains opt-in and default lexical behavior is unchanged; run with `npm run eval:semantic`.

## Settings

- User settings only: project configs may set only `domains` and `writePolicy`. Invalid values warn and resolve to null.
- Schema: `pi-dual-mem.schema.json` `semantic` group (`provider` field).
