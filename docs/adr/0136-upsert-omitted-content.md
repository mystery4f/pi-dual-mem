# ADR-0136 — Optional content on existing-entry upsert

## Background

`dual_mem_upsert` required `content` on every call while `description` was optional. Updating only the description of an existing entry, or resending the same body to change its index line, forced the model to repeat the whole body, wasting prompt tokens and inviting drift between the resent body and the stored one. The store's upsert contract (`EntryUpsertInput` in `src/entry-store.ts`) keeps `body: string` required and `planEntryUpsert` validates and plans a complete record, so an omitted body has to be resolved before any admission, duplicate, injection-budget or write check runs.

## Decision

- `dual_mem_upsert` accepts `content` as optional in its TypeBox schema. When `content` is omitted, the tool reads the target library, finds the entry by normalized name (`findEntryByName`), and uses that entry's current body for the rest of the pipeline: profile document style check, admission check, documented-duplicate check, injection-budget preview, pending confirmation snapshot and the store upsert (`resolveUpsertContent` in `src/tools/upsert.ts`).
- When `content` is omitted and no entry has that normalized name, the call is refused with `E_INVALID` (`content is required when creating a new entry; no entry named "<name>" exists in <location>`) and the store is untouched. An explicitly empty `content` still reaches store validation and fails as an empty body.
- The store and `upsertEntry` keep `content: string` required; only the tool resolves the omitted body, so curation, dream confirmation, dry-run planning and import keep their complete-record contract.
- `description` semantics are unchanged: omitting it still writes the entry without an explicit description, so the index line derives from the body.
- The tool description, the `content` schema description, `docs/usage.md` and `docs/usage.zh-CN.md` state that `content` is required for a new entry and optional on update. Tool call cards render an omitted content as `(not provided)`.

## Rejected options

- **Make `body` optional in `EntryUpsertInput` and merge in `planEntryUpsert`**: every store caller would inherit patch semantics, and dry-run projections would need the merge to match the live write path; the tool is the only surface where omission is a convenience for the model.
- **Require callers to read the entry first and resend the body**: that is the workflow the change removes; it doubles prompt tokens and lets the model resend a stale or paraphrased body.
- **Add a separate `dual_mem_update` tool**: a second write tool splits the contract, naming and prompt guidance across two surfaces for one optional field.
- **Preserve `description` when omitted too**: changes existing update semantics beyond the reported problem; description omission keeps deriving the index line from the body.

## Consequences

- Updating only `description` or other fields no longer needs the body resent; an update with an unknown name still fails with a clear error instead of creating an empty entry.
- `resolveUpsertContent` reads the library before admission and injection-budget checks; that read matches the store read the admission name check already performs on some paths.
- Pending confirmations capture the resolved body at request time, so confirmation writes the body the model saw when it asked.
- `test/unit/tool.test.ts` covers updating without `content` while keeping the stored body, and refusing a new entry without `content`.
