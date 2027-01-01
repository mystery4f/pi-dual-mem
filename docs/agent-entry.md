# Agent and contributor entry

Internal entry point for agents and contributors working on this repository. Humans installing or using the plugin should read [`README.md`](../README.md) and [`docs/usage.md`](usage.md) instead.

## Repository rules

- [`AGENTS.md`](../AGENTS.md) — language, naming, issue tracker, ADR and review-gate rules.
- [`docs/agents/`](agents/) — repo conventions for domain docs, the GitHub issue tracker and triage labels.
- [`GLOSSARY.md`](../GLOSSARY.md) — domain terms used by the design documents.

## Documentation index

| Document | Language | What it covers |
| --- | --- | --- |
| [`docs/usage.md`](usage.md) / [`docs/usage.zh-CN.md`](usage.zh-CN.md) | English / 中文 | User guide: install, daily workflow, command and tool reference, settings and troubleshooting. |
| [`CHANGELOG.md`](../CHANGELOG.md) | English | Change history. |
| [`docs/scope-v3.md`](scope-v3.md) | 中文 | Current v3 scope: domain memory, storage rules, acceptance lines, and delivery slices. |
| [`docs/tools-v1.md`](tools-v1.md) | 中文 | Tool contracts for `dual_mem_*`, write behavior, cards, and entry format. |
| [`docs/persistence-architecture.md`](persistence-architecture.md) | English | Every file and directory the plugin reads or writes. Also [`zh-CN`](persistence-architecture.zh-CN.md). |
| [`docs/adr/`](adr/) | English | Architecture decision records, ADR-0001 through ADR-0137. |
| [`docs/plan-multi-repo-projects.md`](plan-multi-repo-projects.md) | 中文 | Multi-remote and multi-repository project identity (ADR-0021). |
| [`docs/eval-curation.md`](eval-curation.md) | 中文 | Deterministic curation evaluation, holdout, and replay fixtures. |
| [`docs/eval-replay.md`](eval-replay.md) | English | Replay memory-effects evaluation, frozen snapshots, task fixtures, and report isolation. |
| [`docs/semantic-search.md`](semantic-search.md) | English | Optional semantic retrieval provider and ranking behavior. |
| [`docs/eval-semantic.md`](eval-semantic.md) | English | Semantic-retrieval holdout evaluation and its limits. |
| [`docs/handoff-2026-12-17.md`](handoff-2026-12-17.md) | English | Handoff notes for the dream-cycle and UI follow-up session. |
| [`docs/review-v1.md`](review-v1.md) | 中文 | Client-side design review. |
| [`docs/review-response.md`](review-response.md) | 中文 | Response and disposition of the v1 review. |
| [`docs/scope-v1.md`](scope-v1.md), [`docs/scope-v1.1.md`](scope-v1.1.md), [`docs/scope-v1.2.md`](scope-v1.2.md), [`docs/scope-v2.md`](scope-v2.md) | 中文 | Historical scope documents; use v3 for current behavior. |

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
