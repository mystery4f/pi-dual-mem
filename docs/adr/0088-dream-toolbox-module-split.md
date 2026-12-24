# ADR-0088 — Split the dream toolbox into group modules

## Background

`src/dream-toolbox.ts` had grown to 2,058 lines and mixed four cohesive tool
groups with the shared per-run state, result budgeting, argument parsing, the
proposal staging protocol from ADR-0083, proposal conflict checks and the
`DreamToolbox` facade. Investigation, proposal, validation and finishing tools
could only be reached by importing the whole toolbox module, and a change to
one group loaded every other group's dependencies and helpers.

The pi registration adapter already lives in `src/dream-tools.ts`; this change
only splits the module that owns the tool behavior. Public tool names, schemas,
messages, refusal codes and runtime behavior stay identical. ADR-0083's
`ProposalRequestReader` and staging protocol structure stays intact and only
moves into its own module.

## Decision

Split `src/dream-toolbox.ts` into cohesive modules under `src/dream/` and
delete the old file, with no compatibility re-export barrel:

| Module | Owns |
| --- | --- |
| `src/dream/tool-state.ts` | `DreamToolState`, `DreamToolRunState`, `DreamToolboxContext`, staged group and finish result types, `beginDreamToolRun`, `getFinishedDreamResult`, `getStagedDreamProposalKeys`, `createDreamToolRunState`, `resolveDreamToolInvocation`, result-budget constants and `computeDreamToolResultBudget` |
| `src/dream/tool-support.ts` | result shaping, `runWithBudget`, `DreamToolboxGroup` base class, argument readers and `PROPOSAL_TOOL_OPTIONS` |
| `src/dream/investigation.ts` | `DreamInvestigationTools`, investigation constants and read helpers, `compactOperationRow` and `DREAM_OPERATION_ROW_MAX_CHARS` |
| `src/dream/proposal-request.ts` | `EntryScopeArgs`, `readEntryScope`, `entryScopeFields`, `ProposalRequestReader`, refusal signal, request types and operation helpers from ADR-0083 |
| `src/dream/proposal-checks.ts` | proposal service availability, existing-bundle conflict lookup and documented-content duplicate checks shared by staging, validation and finishing |
| `src/dream/proposals.ts` | `DreamProposalTools`, `stageProposal`, `stageProposalRequest`, the `propose*` descriptors and `withdrawProposal` |
| `src/dream/validation.ts` | `DreamValidationTools` and operation description formatting |
| `src/dream/finishing.ts` | `DreamFinishingTools` and profile document bundle auto-apply detection |
| `src/dream/toolbox.ts` | `DreamToolbox` facade composing the four group classes |

The module boundary follows the data flow and stays acyclic:

```
tool-state ── tool-support ── proposal-request
                    ├────────── proposal-checks ── proposals
                    ├────────── investigation      validation
                    └────────── finishing
toolbox ── investigation, proposals, validation, finishing
```

`src/dream-tools.ts` remains the registration adapter and imports the facade
and run-state helpers from their new modules. `src/dream-durable.ts`,
`src/dream-runtime.ts`, `test/unit/dream-toolbox.test.ts`,
`test/unit/dream-tools.test.ts` and the other test importers point at the
owning module directly.

## Rejected options

- **Keep `src/dream-toolbox.ts` as a re-export barrel**: it would preserve the
  old import path while hiding which module owns each group and symbol, keep
  every consumer coupled to the entire toolbox surface, and repeat the rejected
  barrel option from ADR-0077.
- **Split into one file per tool method**: the methods share the group state,
  parsing order and staging protocol; per-method files would multiply imports
  and make the shared contract harder to follow.
- **Fold the proposal request reader into `proposals.ts` or the checks into
  the request module**: the reader is the shared staging protocol from ADR-0083
  and the conflict/document checks are used by validation and finishing too;
  keeping them separate names the shared boundary.
- **Merge run state and execution support into one module**: state lifecycle is
  a typed contract for callers and tests, while execution support is an
  internal toolbox seam; separating them keeps the public state surface small.
- **Redesign the staging protocol or change tool behavior**: out of scope. This
  is a pure move with identical tool names, schemas, messages and refusal codes.

## Consequences

- `src/dream-toolbox.ts` no longer exists; every importer names the owning
  module, and each tool group is directly importable and testable.
- The proposal staging protocol from ADR-0083 lives in
  `src/dream/proposal-request.ts` with the same reader, refusal signal and
  operation helpers.
- The dependency graph is one-way: `tool-state` → `tool-support` →
  `proposal-request`/`proposal-checks` → `proposals`, with investigation,
  validation and finishing above the shared support layer and `toolbox` as the
  composition root, so Biome's import-cycle rule stays clean.
- Existing tests were updated only at their import sites; no test expectations
  or runtime behavior changed.
- `npm run verify` covers the split through typecheck, lint, the English check,
  docs checks and the unit and integration suites.
