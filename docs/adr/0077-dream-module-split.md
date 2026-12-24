# ADR-0077 — Split the dream module into four deep modules

## Background

`src/dream.ts` had grown to 2,663 lines and 73 exports. It mixed pure prompt text and deterministic findings rendering, strict model-output validation, journal and checkpoint normalization with bounded handoff rendering, and the run orchestration that reads stores, persists candidates, writes reports and updates the shared state. The phase-5 split listed in `docs/plan-refactor-phases.md` was deferred until a scheduled change had to edit the file; this change lands that deferred split without changing runtime behavior.

The split had to keep every public symbol's name, signature and runtime behavior identical, keep one-way module dependencies with no import cycle, and leave no compatibility re-export barrel behind.

## Decision

Split `src/dream.ts` into four modules that own their symbols, delete `src/dream.ts`, and point every importer at the module that owns the symbol it uses.

| Module | Owns | Depends on |
| --- | --- | --- |
| `src/dream-journal.ts` | Journal and checkpoint types and limits, `normalizeCheckpoint`, `truncateJournalText`, `normalizeDreamJournal`, `dreamHandoffBudget`, `buildDreamHandoff` | No dream module (leaf) |
| `src/dream-prompt.ts` | Prompt and finding constants, tool-name tables, snapshot, prompt, notice and steer types, `computeDeterministicFindings`, `renderDreamFindings`, `describeScanWindow`, `renderRejectionFeedbackBlock`, `buildDreamInstructions`, `buildDreamPrompt`, `buildDreamRoundRequestBlock`, `formatDreamNotice`, `summarizeDreamReport` | `dream-journal` for truncation |
| `src/dream-validation.ts` | Validation and executor-result types, `DREAM_MAX_CANDIDATES`, `validateDreamOutput`, `validateDreamResult`, `assertDreamPromptFitsContext`, `DreamExecutorError` | `dream-prompt` and `dream-journal` |
| `src/dream-run.ts` | Progress, runtime, options and report types, work-mode limits, `throwIfDreamAborted`, `readDomainCatalog`, `executeProvisionalCandidate`, `runDream` | `dream-journal`, `dream-prompt` and `dream-validation` |

The boundary follows the data flow: journal rendering is pure and lowest; prompt rendering sits above it; validation consumes prompt and journal types to parse model output; the runner composes all three and is the only module that touches stores, files, the dream lock and the pending queue. A constant or type lives in the lowest module that owns its meaning so the dependency graph stays acyclic.

## Rejected options

- **Keep `src/dream.ts` as a re-export barrel**: it would preserve the old import site while hiding which module owns each symbol, keep every consumer coupled to the whole dream surface, and defeat the point of narrow interfaces.
- **Split by line ranges into several shallow files without ownership rules**: prompt builders, validation and run state share constants and types, so arbitrary slices would either duplicate definitions or introduce import cycles.
- **Add a fifth shared constants/types module**: the four modules keep shared limits in the lowest module that uses them (for example context reserve in `dream-journal.ts`, report limits in `dream-prompt.ts`) without adding another public surface.
- **Move validation or execution helpers into `dream-run.ts`**: that would make `dream-durable.ts` and tests import the runner just to validate model output, and would hide the model-output contract behind the orchestration layer.
- **Change behavior or add new exports while moving code**: out of scope; this is a pure move with the same public names, signatures and runtime behavior.

## Consequences

- `src/dream.ts` no longer exists; every import names one of the four owning modules.
- Public symbol names and signatures are unchanged; callers and tests were updated only at the import sites.
- The module boundary is one-way: `dream-journal` → `dream-prompt` → `dream-validation` → `dream-run` (with each later module also able to import the earlier ones), so Biome's import-cycle rule stays clean.
- `docs/plan-refactor-phases.md` marks the `src/dream.ts` part of Phase 5 as landed; splits of the other large files remain deferred.
- `npm run verify` covers the move through typecheck, lint, the English check, docs checks and the existing test suite.
