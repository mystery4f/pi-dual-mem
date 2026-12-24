# ADR-0098 — Close the capture-store observation re-export window

## Background

ADR-0085 extracted capture observation parsing, project resolution, the tool
argument and result helpers and the observer from `src/capture-store.ts` into
`src/capture-observation.ts`, but left a compatibility block in the store that
re-exported the moved types and functions so existing import sites and the
historical parser tests kept their existing names. That window has two costs:
the same observation symbol can be imported from two modules, and an import
from `capture-store` hides which module actually owns it.

The package is an internal pi extension with one entry point, `src/index.ts`.
No external package consumes these modules, so the compatibility path protects
no published API.

## Decision

- Delete the two `export ... from "./capture-observation.js"` blocks from
  `src/capture-store.ts`.
- Make `src/capture-observation.ts` the only module that exports the
  observation types (`CaptureTool`, `CaptureProject`, `CaptureAppendInput`,
  `CaptureAppendResult`), the tool limits and parsers
  (`CAPTURE_TOOL_TARGET_LIMIT`, `CAPTURE_TOOL_ERROR_LIMIT`, `captureToolPath`,
  `captureToolTarget`, `captureToolError`) and project resolution
  (`resolveCaptureProject`, `clearCaptureProjectCache`).
- Repoint every consumer to the owning module: the `memory-captures`,
  `memory-dream` and `memory-diagnostics` command handlers, dream triggers,
  pending review, the `dual_mem_list_pending` tool and
  `test/unit/capture-store.test.ts`.
- Keep the surface `capture-store` owns in place: `CaptureStore`,
  `CaptureRecord`, `CaptureInspectResult`, `CaptureClearResult`, the capture
  window and lock constants and the dream-lock types. `CaptureRecord` is a
  persisted-store type, so its consumers continue to import it from
  `capture-store`.
- ADR-0085's re-export window is closed: no observation symbol has a second
  import path, and no compatibility alias or duplicate export remains.

## Rejected alternatives

- **Keep the compatibility block until a major release**: the package has no
  external importers, so no release boundary requires the extra path; keeping
  it is pure architecture debt.
- **Keep the block and mark it deprecated**: a deprecated second path still
  hides the owner from call sites and lets new code keep importing observation
  symbols through the store.
- **Move `CaptureRecord` into the observation module to remove every
  `capture-store` import from dream modules**: the persisted record shape and
  its validation belong to the store; moving it would change ownership without
  removing the re-export this decision targets.

## Consequences

- Every capture observation symbol has one owner and one import path; an import
  statement now tells a reader which module implements the behavior.
- `src/capture-store.ts` is no longer a barrel and cannot grow a second public
  surface again; new observation exports are added only to
  `src/capture-observation.ts`.
- No runtime or file-format behavior changes: the same functions and types are
  used, only the import specifiers move. `npm run verify` covers typecheck,
  lint, the English and docs checks and the full test suite.
