---
type: source
title: "Immutable snapshot transitions: lazy fallback and fresh empty values"
status: insight
category: refactor
created: 2026-12-31
updated: 2026-12-31
slug: immutable-snapshot-transitions-lazy-fallback-and-factory
---

# Immutable snapshot transitions: lazy fallback and fresh empty values

Two review notes on a "collapse mutable fields into one immutable value" refactor that are worth keeping:

- Passing a pre-computed fallback value into a pure transition function makes the caller pay for it on every call, even when the branch that uses it is not taken. Pass a thunk (`() => items`) so the fallback is computed only when the transition needs it; the rule stays inside the pure function and the cost stays out of the common path.
- A module-level `EMPTY_*` constant that holds arrays or nested objects is shared by every consumer even when the type is `readonly`. Export a factory (`emptyPendingSnapshot()`) that builds fresh arrays/summary per instance, so a future consumer cannot mutate shared state through a cast.
- When proving immutability per transition in tests, clone the input (`structuredClone`) before the call and assert `expect(current).toEqual(before)` plus `expect(result).not.toBe(current)` — output-only assertions do not catch in-place mutation.

Applied in pi-dual-mem: `src/pending-snapshot.ts` (ADR-0132), reviews of commits 22e1147 → 066ee18.

*Category: refactor*

---
*Captured: 2026-12-31*

## Related

_Add links to related pages._
