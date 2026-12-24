# ADR-0099 — One error-normalization module

## Background

Every module that caught an unknown value repeated the same helper to turn it into text:
`error instanceof Error ? error.message : String(error)` was copied into 17 modules under
names `errorText` and `errorMessage`. Four more modules repeated an `errorCode` helper that
reads a string `code` field from non-Error objects. The copies were byte-identical, so any
future change to normalization (or a fix to one copy) would have to touch every file, and
tests could only cover the behavior indirectly through each caller.

## Decision

- Add `src/errors.ts` exporting three helpers:
  - `errorText(error)` — returns `error.message` for `Error` instances and `String(error)`
    otherwise.
  - `errorMessage(error)` — an alias of `errorText`, kept so callers that already used this
    name keep their wording and imports minimal.
  - `errorCode(error)` — returns the stringified `code` field of a non-null object error,
    or `undefined` when the field is absent.
- Route all listed callers through `src/errors.ts` and delete their local helper copies.
  Behaviour and every emitted message stay identical.
- Add `test/unit/errors.test.ts` covering Error messages, non-Error values, the alias and
  absent/present/non-string codes.

## Rejected alternatives

- **Keep per-module copies**: the bodies were identical and the duplication invites drift
  between modules that format the same thrown values.
- **Export only one of `errorText`/`errorMessage`**: renaming all call sites would add noise
  without behavior change; an alias keeps the diff small while leaving one implementation.
- **Export a class or wrapper object**: callers only need pure functions and the module has
  no state, so an object wrapper would add indirection without benefit.
- **Change the stringification fallback**: behavior preservation is required, so
  `String(error)` and the object-shape check for `code` stay exactly as before.

## Consequences

- Error text and code extraction have one definition and one unit-test surface.
- Error messages from the listed modules remain byte-identical.
- Modules outside the listed set may adopt the same helpers later without changing
  behavior; that is left to follow-up work so this change stays scoped to the review
  candidate.

## Acceptance links

- Error normalization semantics: `test/unit/errors.test.ts`.
