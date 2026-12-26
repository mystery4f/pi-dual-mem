# ADR-0105 — Profile `writePolicy.confirm` as a real pending confirmation

## Background

`writePolicy.profile` defaults to `confirm` in `src/config-catalog.ts`, and the schema, README and config panel all describe `confirm` as returning a pending id. The code did not: `src/tools/upsert.ts` rewrote `confirm` to `auto` for the profile persona document, and dream finishing applied a profile document bundle directly through `applyBundleImmediately`. The configuration value and the actual behavior disagreed, so a user who chose `confirm` got direct writes, and the documented default could not be trusted. ADR-0070 introduced that bypass on the assumption that the user does not review the persona document.

## Decision

- Remove the `confirm` to `auto` rewrite in `src/tools/upsert.ts`. A profile upsert under `confirm` goes through `pendingWrites.add` like any other confirm write; `MemoryScope` already includes `profile`. Confirmation runs the same `performUpsert` path (admission, body limit, capacity, change log) as a direct write.
- Dream finishing (`src/dream/finishing.ts`) applies a profile document bundle directly only when the effective `writePolicy.profile` is `auto`. Under `confirm` the bundle is saved as a pending proposal bundle (`createBundleProposal`) and applied when the user confirms it in `/dual-mem pending`; the dream proposal service exposes `profileWritePolicy` (`writePolicyFor(options.writePolicy, "profile")`) so the decision uses the configured value.
- `off` keeps its behavior: a direct upsert refuses with `writePolicy=off`, and a dream profile document bundle fails to apply and stages nothing.
- Existing user configs with `confirm` take effect immediately; no migration and no new config key.
- Prompt and documentation text follow the code: the dream instructions (`src/dream-prompt.ts`), the host guidance (`src/injection.ts`) and `skills/pi-dual-mem/SKILL.md` describe the profile write policy instead of promising a direct apply. ADR-0070 stays as written and is narrowed by this ADR.

## Rejected options

- **Remove `confirm` and keep only `auto/off`**: the value is documented in the schema, README and config panel, and it is the default; removing it would break existing configs and drop the safety gate the user asked for (ADR-0068). Making the value match its documentation is smaller than removing the option.
- **Keep the direct-apply bypass for the profile persona document**: the bypass is exactly the mismatch this ticket removes; a default of `confirm` that silently behaves as `auto` teaches the user the config key is unreliable.
- **Apply dream profile bundles directly and only gate `dual_mem_upsert`**: dream is the largest writer of the profile document, so the default policy would still not hold where it matters most.
- **Stage a dream profile bundle in the review store while ignoring `writePolicy.profile`**: then `auto` would also become pending, changing the `auto` contract.

## Consequences

- With the default configuration, a profile upsert returns a pending id and the profile store is unchanged until the user confirms; after confirmation the entry is written through the normal validation, capacity and change-log path.
- A dream run under the default configuration leaves its profile document bundle pending in `/dual-mem pending`; under `auto` it is still applied directly at `dream_finish_dream`.
- Tests in `test/unit/profile-document.test.ts`, `test/unit/tool.test.ts` and `test/unit/dream-toolbox.test.ts` assert config value equals behavior for `confirm`, `auto` and `off`, including the dream profile bundle path under `confirm` and `off`.
- `npm run verify` covers the change through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
