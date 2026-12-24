# ADR-0087 — Split the command module into dispatcher, grammar and handler modules

## Background

`src/commands/memory.ts` had grown to 1,580 lines and carried four responsibilities in one file: the `/dual-mem` registration and dispatcher, inline argument parsing and validation, autocomplete/help data, and 20+ handlers spanning status, memory browsing, configuration, captures, quarantine, pending review and dreams. Every handler was reachable only through the registered command, so direct tests needed a fake `ExtensionAPI` plus command lookup, and a reviewer could not see which code served which subcommand without reading the whole file. This is the `src/commands/memory.ts` slice named in phase 5 of `docs/plan-refactor-phases.md` after the `src/dream.ts` split in ADR-0077.

The split had to keep the registered command name, description, every subcommand name and alias, every help/usage string and autocomplete behavior byte-identical. Pi's third-level argument completion is unreliable, so multi-word subcommands stay single hyphenated tokens (`config-fill`, `dream-run`, `dream-view`); no subcommand was renamed.

## Decision

Keep `src/commands/memory.ts` as the registration entry point and a thin dispatcher: it tokenizes arguments, performs arity checks, calls `options.ensureConfig?.()` at the same point as before and routes to one handler module. Everything else moves into cohesive modules under `src/commands/`, and each handler is exported from the module that owns it.

| Module | Owns | Depends on |
| --- | --- | --- |
| `src/commands/memory.ts` | `registerMemoryCommand`: command registration, description, completion hook, thin routing and arity checks | grammar, autocomplete, options and the handler modules |
| `src/commands/memory-options.ts` | The `MemoryCommandOptions` interface and default panel refresh intervals | Leaf types only |
| `src/commands/memory-grammar.ts` | `parseCommandArgs`, `parseDomainNewArgs`, `dreamRoundRequestError`, `parseLogLimit`, `parseFeedbackLimit`, `isValidCapturesArgs`, `joinRequestText`, `isKnownShowTarget`, `COMMAND_USAGE` | `dream-journal` limit only |
| `src/commands/memory-autocomplete.ts` | `completeMemoryArgs`, `SUBCOMMAND_ITEMS` and the show-target items | `memory-options` type |
| `src/commands/memory-format.ts` | `formatChange`, `pickDomainsSection`, `percentOf`, `estimateTokens`, `countSnapshotEntries` | `changes`, `domain-heading`, `format-date` |
| `src/commands/memory-libraries.ts` | `LibraryReport`, `readLibraryReports` and `describeLibrary` shared by status, audit and the memory panel | `domain-stores`, `entry-store`, `provenance` |
| `src/commands/memory-status.ts` | `showStatus`, `audit`, `resetUsageCounters`, `refreshSnapshot` | `memory-libraries`, `memory-format` |
| `src/commands/memory-crud.ts` | Memory browsing and history: `showEntries`, `showMemoryPanel`, `showLog`, `undo` | `memory-format`, `memory-grammar`, `memory-libraries` |
| `src/commands/memory-diagnostics.ts` | Read-only `runDoctorCommand` and `runSearchCommand` | `doctor`, `memory-search`, `capture-store`, `session-domains` |
| `src/commands/memory-captures.ts` | `runCapturesCommand`: capture inspect and confirmed clear | `capture-report`, `capture-store`, `memory-grammar` |
| `src/commands/memory-quarantine.ts` | `handleQuarantine`: list, show and delete quarantine records | `memory-options` type |
| `src/commands/memory-feedback.ts` | `showFeedback`: work-mode feedback ledger view | `memory-grammar`, `work-mode-feedback` |
| `src/commands/memory-config.ts` | `selectSessionDomains`, `createDomain`, `openConfigPanel`, `fillConfigDefaultsCommand` | `config-writer`, `session-domains` and the config/domain UI panels |
| `src/commands/memory-pending.ts` | `showPendingPanel` | `pending-panel`, `memory-options` |
| `src/commands/memory-dream.ts` | `handleDreamSay`, `handleDreamRun`, `handleDreamRetry`, `handleDreamReset`, `showDreamView` | `dream-state`, `dream-view`, the dream UI panels, `memory-grammar` |

`src/commands/memory.ts` re-exports only the `MemoryCommandOptions` type so existing import sites and tests keep one public option type; it is not a re-export barrel for handlers. The stray `displayMemoryPath` re-export moved to its owning module: `test/unit/memory.test.ts` now imports it from `src/display-path.ts`. The extraction is behavior-preserving: the only code reshaped is the argument helpers, which preserve the original checks and notification order, and the inline dream handlers, which moved verbatim into `memory-dream.ts` with the dispatcher keeping the same arity conditions.

New direct tests cover the extracted grammar and completion helpers (`test/unit/command-grammar.test.ts`) and the exported handlers and formatting helpers (`test/unit/command-modules.test.ts`); existing command and integration tests remain unchanged except the `displayMemoryPath` import path.

## Rejected options

- **Split by line ranges into arbitrary files without ownership rules**: handlers share options types, library loading and formatting; arbitrary slices would duplicate imports and create cycles. Grouping by concern keeps dependencies one-way: options/grammar/format/libraries are leaves, handlers depend on them, and the dispatcher depends on handlers.
- **Keep `src/commands/memory.ts` as a barrel that re-exports every handler**: that hides each handler's owner and keeps tests coupled to the whole command surface; handlers live in and are imported from their owning module.
- **Rename multi-word subcommands to single tokens or change help text**: pi's third-level argument completion is buggy, so the existing hyphenated tokens and all usage strings are kept identical; this is a pure move.
- **Move handler tests into integration tests only**: the reason for the split is direct testability, so grammar helpers and the exported handlers now have unit tests that do not register the command.
- **Change validation order while extracting helpers**: checks such as `changeLog` availability before log-limit validation and dream-undefined before request validation keep their original order and wording.

## Consequences

- Each handler has one owning module and is directly importable and testable; `src/commands/memory.ts` drops from 1,580 lines to the command registration and dispatcher.
- Command registration, subcommand names, aliases, help text, usage messages and autocomplete responses are unchanged; `npm run verify` covers typecheck, lint, English and docs checks plus the existing and new tests.
- Adding a subcommand now means adding a grammar/usage entry where needed, a handler in the matching concern module, a dispatch branch in `memory.ts` and completion items if applicable.
- `docs/plan-refactor-phases.md` records the command split as landed; the remaining phase 5 slices are `src/dream-tools.ts`, `src/ui/pending-panel.ts` and `src/ui/config-panel.ts`.

## Acceptance links

- Grammar and completion helpers: `test/unit/command-grammar.test.ts`, `test/unit/command-modules.test.ts`.
- Existing command tests: `test/unit/memory.test.ts`, `test/unit/dream-say.test.ts`, `test/unit/work-mode-feedback.test.ts`.
- Command registration, help and subcommand behavior: `test/integration/command.test.ts`, `test/integration/captures-command.test.ts`, `test/integration/search-command.test.ts`, `test/integration/doctor.test.ts`, `test/integration/session-domains.test.ts`, `test/integration/memory-panel-command.test.ts`, `test/integration/dream-view.test.ts`.
