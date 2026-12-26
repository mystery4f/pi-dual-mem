# ADR-0108 — Injection report, 80% warning and a hard write cap

## Background

`MEMORY_GUIDANCE` is injected into every turn and `limits.injection` bounds the total injected characters, yet the user could not see how much of the budget was used. Truncation happened silently in `src/injection-budget.ts`, and a large upsert could grow the library past the cap without any error.

## Decision

- `src/injection.ts` exports `InjectionReport` with per-section `chars`, `entries`, `truncated` and `dropped`, plus `totalChars`, `capChars`, `overCapBy` and `estimatedTokens`. Tokens are estimated as CJK characters × 1 + other characters / 4 (ceil) and are display-only.
- `MEMORY_GUIDANCE` moves first in the section order so the stable prefix comes first, and is kept at or below 2,000 characters. Explanatory text moves to `skills/pi-dual-mem/SKILL.md`.
- `limits.injection` remains the only hard limit. `/dual-mem status` and `doctor` print one injection line with per-section characters and whether entries were truncated; 80% or more shows a warning, over cap a failure.
- `dual_mem_upsert` projects the injection and refuses a write that would exceed the cap with `E_INJECTION_OVER_CAP`, listing the heaviest entries. There is no force switch; the user deletes or raises `limits.injection`.
- `applyInjectionBudget` counts the guidance toward the cap and exposes the report through `budget.report`; snapshots carry it so resumed sessions keep the last report.

## Rejected options

- **A second budget key for guidance**: one limit is easier to reason about and keeps the existing configuration shape.
- **Silent truncation only**: the user cannot tell whether the library is being cut; the status and doctor lines make it visible.
- **Forcing an upsert through with a flag**: silent overshoot defeats the hard cap; refusal leaves the store unchanged and points at the heaviest entries.

## Consequences

- Every status and doctor run shows the injection usage, truncation and estimated tokens.
- The token figure is a cheap estimate for display only, not exact token accounting.
- Tests cover the report, guidance ordering and length, status/doctor threshold warnings, and the `E_INJECTION_OVER_CAP` refusal with the store unchanged.
