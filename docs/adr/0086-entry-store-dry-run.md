# ADR-0086 — Dry-run proposal bundles on EntryStore rules

## Background

`simulateBundle` in `src/bundle-transaction.ts` kept its own `SimulatedStore`: a
`Map<string, EntryRecord>` copy of each touched library plus a separately coded
copy of entry rules. The parallel store re-implemented name matching, unchanged
detection, record construction and the final index-budget projection beside
`EntryStore`. It also carried a second copy of domain-name and
domain-description validation beside `config-writer`'s validators.

Two copies of the rules can drift. They already used different name
normalization for lookups (`normalizeBundleEntryName` versus
`normalizeEntryFields`), different `modifiedAt` handling, and two independent
index-budget checks. The result was that a proposal could be validated against
one interpretation of an entry and applied against another, and a rule added to
the live store would not protect the dry run.

## Decision

- `src/entry-store.ts` owns one rule core for live writes and dry runs:
  - `planEntryUpsert(input, entries, limits, now)` normalizes and validates the
    payload, finds an existing entry, decides `added` / `replaced` /
    `unchanged`, builds the record and computes current and projected index
    usage. `EntryStore.upsertLocked` and the dry run both call it.
  - `validateEntryUpsertInput` is the exported free-function form of the
    store's preflight validation; `EntryStore.validateUpsertInput` delegates to
    it.
  - `findEntryByName` is the one exact-name matcher, and
    `exceedsIndexBudget(projected, limit, currentUsage)` is the one index-growth
    predicate used by both the live write check and the bundle-level check.
- `EntryStore.beginDryRun()` returns an `EntryStoreDryRun`: an in-memory
  candidate layer over one real store. It snapshots `EntryStore.read()` and
  exposes `planUpsert` / `applyUpsert`, `deleteExact`, `read` and
  `checkIndexBudget`. It never creates, writes or deletes files.
- `simulateBundle` drops `SimulatedStore` and holds one `EntryStoreDryRun` per
  touched library directory. Its upserts plan through the dry run and record
  the plan only after admission and baseline checks pass; deletes go through
  the dry run's exact-name deletion. The final per-library check is
  `EntryStoreDryRun.checkIndexBudget`, preserving the bundle rule that an
  intermediate write may exceed the index budget while the final state may not.
- `baselineMismatch` centralizes the proposal/preflight baseline comparison for
  both domain and entry operations.
- `src/config-writer.ts` exports `validateDomainName`, `validateDomainDescription`
  and `validateDomainFields`. `simulateBundle` calls the same
  `validateDomainFields` as the config writers, with the bundle's existing
  reserved-library wording and its description content-safety option. The
  refusal text sent to callers is unchanged.
- `resolveBundleEntryTarget` and `resolveBundleEntryStores` centralize scope
  resolution for the dry run, `applyBundle`, `confirmBundle` and
  `applyBundleImmediately`, so every path resolves a location through
  `DomainStores.resolveWithExtras` once.
- `applyBundle` still applies through the real `EntryStore.upsertUnlocked` /
  `deleteExactUnlocked`; those methods now call the same `planEntryUpsert` and
  name-matching rules as the dry run.

Public behaviour is unchanged: refusal codes, messages, execution order,
config writes, change-log entries, snapshots, journals, rollback and resource
locks keep their existing contracts. The only observable improvement is that a
proposal's dry run now matches what the live store will decide.

## Rejected alternatives

- **Keep `SimulatedStore` and test the two copies against each other**: the
  copies would still exist and a new rule would still need two edits; parity
  tests only catch drift after it happens.
- **Implement the dry run inside `bundle-transaction.ts`**: it would need
  `EntryStore`'s private matching, unchanged and index logic anyway, either as
  copied code or as newly exported internals. Putting the candidate layer on
  `EntryStore` keeps the dependency pointing at the store that owns the rules.
- **Write the bundle into a temporary store directory**: that exercises the
  same code but touches disk, creates slugs and backups, and changes crash and
  cleanup behaviour for a read-only validation path.
- **Run the live per-write index check in the dry run**: bundle application
  deliberately skips per-write checks and validates the final state, so an
  intermediate `E_CAPACITY` refusal would change an accepted bundle. The dry
  run keeps the bundle-scoped check.
- **Keep separate domain validators in the bundle path**: the writer and the
  dry run would keep producing different reserved-name and content-safety
  refusals for the same definition.

## Consequences

- Entry matching, unchanged detection, index projection, index-budget growth and
  domain-definition validation each have one implementation; the live store and
  the dry run cannot disagree about them.
- `EntryStore` gains a read-only dry-run API and two shared helpers; existing
  callers and return shapes are unchanged.
- `test/unit/entry-store.test.ts` proves that dry-run planning matches live
  upsert actions, unchanged results, deletion and the bundle-level budget.
- `test/unit/bundle-transaction.test.ts` proves that dry-run validation and
  apply outcomes stay in step, including unchanged/replaced actions and a
  bundle whose intermediate state exceeds the index budget while its final
  state does not.
- Future entry rules belong in `planEntryUpsert` or `EntryStoreDryRun`, not in
  a bundle-local copy.
