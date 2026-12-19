# Semantic retrieval fresh holdout evaluation (#21)

This evaluation checks the optional semantic path added in `ef8c41a` against the
lexical default on a fresh 16-query holdout (`eval/retrieval/semantic-holdout.json`).
The fixture is separate from `eval/curation/holdout.jsonl` and was authored once
for this evaluation; it was not tuned against the lexical results.

## Method

- Corpus: 16 confirmed-style global entries covering tooling, git, memory,
  curation, network, desktop configuration, security, database, notes, process
  control and screenshots.
- Queries: 16 total, four each for `zh` (Chinese), `en` (English), `no-shared`
  (semantically related terms with no lexical overlap) and `mixed`.
- Group A: default `dual_mem_list_memories` mode, no provider configured,
  lexical ranking only.
- Group B: configured `semantic.provider` (inside the `semantic` group) running
  `eval/retrieval/tag-provider.mjs` over the holdout tags. Semantic tags were
  generated once with `group/free-mini` at `thinking: low` from a fixed
  30-tag vocabulary; two tags per text. The eval-only provider maps tags to
  deterministic vectors and cosine search uses the production 0.35 threshold.
- Metrics: recall@5 and precision@5 per query (one expected entry per query),
  no-shared-word recall, and failure fallback equality. `npm run verify` also
  covers default zero-provider behavior through the unit tests.

## Results

| Group | recall@5 | precision@5 | no-shared recall | hits / 16 |
| --- | --- | --- | --- | --- |
| A: lexical only | 0.438 | 0.088 | 0.000 | 7 / 16 |
| B: semantic + lexical | 1.000 | 0.200 | 1.000 | 16 / 16 |

Per-kind recall: `zh` A 0.00 / B 1.00; `en` A 1.00 / B 1.00; `no-shared`
A 0.00 / B 1.00; `mixed` A 0.75 / B 1.00.

Provider failure fallback: every query returned the same entries as lexical-only
with a warning line when the configured command was missing.

## Limits

- The tag vectors come from a fresh LLM tagging pass over synthetic fixture
  entries, not from a production embedding model. The result validates the
  provider protocol and the recall gap the optional path targets; real-provider
  quality will depend on the user's embedding command.
- The fixture contains no private prompts or credentials. Raw tags are stored
  in the committed fixture so CI runs offline and deterministically.

## Reproduction

```sh
npx vitest run test/unit/semantic-eval.test.ts --disable-console-intercept
npm run eval:semantic
```
