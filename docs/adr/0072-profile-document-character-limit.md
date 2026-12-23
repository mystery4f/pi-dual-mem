# ADR-0072 — The profile document has its own 2,000-character body limit

## Background

The profile library holds one persona document (`user-persona`, ADR-0070) whose full body is injected into the system prompt every turn (ADR-0071). Until now the document was bounded only by the shared entry body limit (`limits.entryBody`, default 4,000 characters, `DEFAULT_ENTRY_BODY_LIMIT` in `src/entry-file.ts`), so a full-size profile document could spend 4,000 characters of every turn's prompt. The document is a whole-person summary, not an atomic fact, and every line of it is paid for on every turn; it should stay tighter than a general entry.

## Decision

- Add a fixed constant `PROFILE_DOCUMENT_CHAR_LIMIT = 2_000` in `src/entry-file.ts` beside `DEFAULT_ENTRY_BODY_LIMIT`. It is not a config key.
- The effective profile body limit is `Math.min(entryBodyCharLimit, PROFILE_DOCUMENT_CHAR_LIMIT)`: a user config lowered below 2,000 still wins.
- Enforcement lives in the profile `EntryStore` (`DomainStores.profileStore()` in `src/domain-stores.ts` constructs it with the min limit), so direct upsert, move into profile, dream/curate apply and proposal bundle validation all share the same limit through `validateUpsertInput`.
- `validateDreamOutput` in `src/dream.ts` applies the profile limit to profile-scope operations and the normal `bodyLimit` to every other scope.
- Prompt and doc text names the 2,000-character cap: the profile paragraph in `src/injection.ts`, `PROFILE_DOCUMENT_STYLE_RULE` in `src/library-descriptions.ts`, the dream prompt's Profile document rule in `src/dream.ts`, the `dual_mem_upsert` scope description, `skills/pi-dual-mem/SKILL.md` and `README.md`. The `dual_mem_upsert` `content` schema `maxLength` stays 4,000 because the tool serves every scope; the store error enforces the profile cap.

## Rejected options

- **Lower the global `limits.entryBody` default.** That caps every domain entry and every non-profile dream proposal at 2,000 characters too; the tighter limit is specific to the always-injected profile document.
- **Set the cap to 1,500 characters.** The current document is already about 1,280 characters; 1,500 leaves almost no headroom for new evidence and forces constant compression.
- **Add a config key for the profile limit.** An unneeded knob: the value is a product decision about prompt cost, not a per-user tuning parameter.

## Consequences

- A profile upsert, move, dream apply or bundle validation with a body over 2,000 characters fails with `E_INVALID` naming the limit 2000; non-profile entries keep the configured `entryBodyCharLimit` (default 4,000).
- When `entryBodyCharLimit` is configured below 2,000, the lower value applies to profile too.
- The injected `<dual-mem-profile>` block is bounded at 2,000 characters per turn.
- `src/curate.ts` heuristic proposals only target `global` or `domain` (`CurateProposal.scope`), so its body-length warning keeps using `config.entryBodyCharLimit`.

## Acceptance

- `test/unit/profile-document.test.ts`: a profile upsert with a 2,000-character body is accepted; 2,001 characters is refused with `E_INVALID` and a message naming limit 2000; a non-profile entry with 2,001 characters is still accepted under the default 4,000 limit; with `entryBodyCharLimit` configured to 1,500 a 1,600-character profile body is refused (min rule).
- `test/unit/profile-document.test.ts`: a profile-scope dream proposal over 2,000 characters is rejected by proposal validation; the same-size non-profile operation passes.
- `test/unit/dream.test.ts`: the dream instructions state the profile document body cap is 2000 characters and `PROFILE_DOCUMENT_STYLE_RULE` carries the 2,000-character budget.
- `test/integration/injection.test.ts`: injected `dual-mem-guidance` states `body <= 2000 characters` for the profile document.
- `npm run check:english` passes: source constants and rules are English.
- `npm run verify` is green.
