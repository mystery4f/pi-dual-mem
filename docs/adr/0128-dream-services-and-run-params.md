# ADR-0128 — Dream services and per-run params

## Background

Two interfaces describe what a dream run needs. `DreamRunOptions` (`src/dream-run.ts`) is one flat object of about thirty-five fields: long-lived stores, the executor, the clock, and the per-run values (caller context, project identity, prompt text, callbacks, signal). `DreamRuntimeDeps` (`src/dream-runtime.ts`) repeats twelve of the same store fields, and `runScheduled` lists them again when it calls `runDream`. Adding one store means editing four places: both interfaces, the `runScheduled` call literal and the `createDreamRuntime` assembly in `src/index.ts`. Nothing marks which fields are shared services and which change on every run.

## Decision

- Split the flat interface into `DreamServices` and `DreamRunParams`. `DreamServices` holds what outlives one run: `agentDir`, `domainStores`, `captureStore`, `reviewStore`, `checkpointStore`, `executor`, `contextWindow`, `pendingWrites`, `changeLog`, `provenance`, `quarantine`, `usage`, `feedbackStore`, `journalStore` and `now`. `DreamRunParams` holds what belongs to one run: `ctx`, `config`, `sessionDomains`, `projectKey`, `projectRoot`, `lastDream`, `modelLabel`, `previousError`, `request`, `extraNotes`, `onChanged`, `onNotice`, `onProgress`, `progressRecord`, `openRuntime`, `assertOwnership`, `signal` and `mode`.
- `runDream(services, params)` takes the two objects. It merges them into one flat `DreamRunOptions = DreamServices & DreamRunParams` for the session internals, so the body of `dream-run.ts` is unchanged.
- `DreamRuntimeDeps` extends `DreamServices` and keeps only the runtime's own members (`openDreamRuntime`, `gate`, `sharedState`, `projectStateStore`, `refreshStatus`, `showProgress`, `clearProgress`, plus the required `agentDir` and `now`). `runScheduled` calls `runDream(deps, { ... })`, passing the runtime's services by reference instead of re-listing them.
- Adding a store now touches `DreamServices` and the one `createDreamRuntime` object literal in `src/index.ts`.

## Rejected options

- **Keep the flat object and only let `DreamRuntimeDeps` extend it**: callers still cannot tell which fields are shared services, and the per-run values stay mixed with the stores.
- **Thread the two objects through every internal helper** (`session.services.x`, `session.params.y`): about 130 mechanical renames inside `dream-run.ts` with no change at the seam.
- **Put `DreamServices` in its own module**: `DreamExecutor` and `DreamProgressRecord` live in `dream-run.ts`, so a separate module would only create a type-only import cycle.

## Consequences

- A new dream store is one field on `DreamServices` plus its value in the `createDreamRuntime` literal; `dream-runtime.ts` and the tests inherit it.
- `runDream` allocates one merged object per run; runs are rare and the merge is a shallow spread.
- Callers pass two arguments. The three shared test helpers (`dream-guard`, `dream-journal`, `dream-recovery`) spread their `overrides` into both objects, so existing `env.run({ mode, executor })` call sites stay unchanged.
