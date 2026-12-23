# ADR-0073 — User instruction files count as documented facts and dream docs

## Background

Duplicate admission checked only repository docs (README, AGENTS.md, docs), while user-level instruction files under the Pi agent directory (`<agentDir>/AGENTS.md`, its parent `AGENTS.md`, and `<agentDir>/context/**/*.md`) already state many durable rules. A memory entry repeating those rules passed admission, and `dream_search_docs` / `dream_read_doc` could not inspect them.

## Decision

- `src/documentation-duplicates.ts` scans three instruction roots in addition to project docs: `<agentDir>/AGENTS.md`, `<parent(agentDir)>/AGENTS.md`, and `<agentDir>/<extraContext.dir>/**/*.md` where `extraContext.dir` comes from `<agentDir>/settings.json` (default `context`). The skills directory is not scanned.
- Existing token-overlap threshold, symlink/out-of-root refusal and file size cap apply unchanged; a missing scan root is skipped silently.
- `findDocumentedDuplicate` and `collectDocumentationSources` accept an optional `agentDir`; `dual_mem_upsert` and dream proposal validation pass the configured agent directory, so direct writes and dream staging/validation/finish share the gate.
- `dream_search_docs` and `dream_read_doc` list and read these files; instruction hits display an absolute path with line number, and reads outside the project or instruction roots are refused with an actionable error naming the allowed roots.
- The dream prompt, `MEMORY_GUIDANCE` and refusal text name repository docs, user instruction files and the LLM wiki as canonical documentation homes.

## Consequences

- A memory entry duplicating a user instruction file is refused with `E_ADMISSION` and the matching path and line.
- Dream docs tools can read the agent instruction files but never the LLM wiki vault or skills directory.
- Tests: `test/unit/documentation-duplicates.test.ts`, dream docs tool tests, and admission tests cover instruction roots, missing roots, path refusal and the dream gate.
