# ADR-0129 — Narrow the dream control module's exported type surface

## Background

`src/dream-control.ts` exports the factory `createDreamControl` plus twelve type names: the command context, the run options, the project resolver shapes, the project-state shape, the journal-entry shape, the conversation shape, the runtime and trigger interfaces, the lock result, the deps interface and the actions interface.

Only the factory is imported by `src/index.ts:29`; the other names are imported by `test/unit/dream-control.test.ts:12-22` before this change so its mocks can be typed. Each shape is a deliberate structural subset of the real collaborator — `DreamControlJournalEntry` drops most of `DreamJournalRun`, `DreamControlProject` keeps only `projectKey` of `CaptureProject`, `DreamControlConversation` keeps only the two methods the reset sequence calls — so the module stays free of pi core and settings-file imports (ADR-0078). The export list, however, made the module's public contract look as large as its implementation: a reader had to learn twelve named types to understand four actions.

## Decision

- Export only `createDreamControl`, `DreamControlContext`, `DreamControlDeps` and `DreamControlActions`. `DreamControlContext` stays exported because it is the generic bound callers pass at the factory call site; `DreamControlDeps` and `DreamControlActions` are the factory's input and output types.
- The seven input shapes (`DreamControlRunOptions`, `DreamControlProjectOptions`, `DreamControlProject`, `DreamControlProjectState`, `DreamControlJournalEntry`, `DreamControlConversation`, `DreamControlDreamLockResult`) and the two collaborator interfaces (`DreamControlRuntime`, `DreamControlTriggers`) stay module-private.
- `test/unit/dream-control.test.ts` derives the shapes it names from `DreamControlDeps<DreamControlContext>` through indexed access, `Parameters` and `ReturnType`; the mock values and every assertion stay unchanged.
- No call site in `src/` changes and no runtime behaviour changes.

## Rejected options

- **Adopt the real collaborator types instead of the structural copies** (`DreamLockResult`, `ManualDreamRunOptions`, `DreamJournalRun`, `CaptureProject`): each real type is wider than what the module reads (`DreamLockResult` adds `verify()`, `DreamJournalRun` requires `at`, `CaptureProject` adds `root` and `cwd`), so importing them would widen the dependency contract every caller must satisfy and pull types from modules that import pi core.
- **Inline the shapes into `DreamControlDeps`**: removes the names but keeps the same declarations; the eleven-member interface would carry nested object literals and wrap badly at the formatter's line width.
- **Delete the module and return the actions to `src/index.ts`** (rejected already in ADR-0078): the reset sequence, the retry journal scan and the steer routing would go back into the extension closure and lose their direct unit seam.

## Consequences

- A reader of `src/dream-control.ts` meets four public names; the input shapes are documented internal detail.
- A caller that needs to name one of the shapes derives it from `DreamControlDeps`; the unit test carries the derived aliases.
- The checked configuration `tsconfig.dev.json` runs with `declaration: false`, so exported interfaces may reference non-exported types; the unchecked `tsconfig.json` sets `declaration: true`, and TypeScript still emits non-exported interfaces into the `.d.ts`.
- Adding a dependency to the module still means naming it in `DreamControlDeps` (ADR-0078), and its shape can now be written inline as a private type without growing the public surface.
