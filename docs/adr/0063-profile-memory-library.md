# ADR-0063 — A separate profile memory library

> Admission wording revised by ADR-0068: profile admission is eager (a preference is a candidate the first time it appears); the guidance text below is kept as the historical decision.
>
> Entry shape narrowed by ADR-0070: the profile library holds ONE persona document entry (fixed name `user-persona`), not a list of atomic profile entries; the typed entry format line below applies to that single entry, document writes apply directly, and all other decisions here stay in force.

## Background

ADR-0020 added `user-profile` as a seventh entry category, meant to hold a distilled description of the person using the plugin. In practice a category is the wrong shape: the profile is not a kind of fact inside a library, it is one global, person-scoped library. Treating it as a category made the same category writable into global, self and shared domains, blurred the injected index, and left write policy with no way to treat profile updates differently from ordinary global or domain writes. The category also carried a contradictory instruction: it was a "distillation" while every other category is one atomic fact.

The plugin already has a built-in global library and a per-project self domain; the profile library should be a third built-in library with the same storage and entry format.

## Decision

- Add a built-in `profile` memory library stored under `<dataDir>/profile/entries/`. It is global and unique: it has no domain activation, no per-project variants and no definition entry.
- Resolve `profile` before `global` in every listing and injection path. The profile index is injected as its own `dual-mem-profile` section before `dual-mem-global`.
- Account profile capacity separately from global capacity. The profile section is never dropped by the injection budget; global, domain and profile each keep their own index limit.
- Profile entries keep the existing typed entry format and use the remaining six categories (`preference`, `architecture`, `decision`, `convention`, `gotcha`, `workflow`). No untyped entry format is introduced.
- Remove `user-profile` from `MEMORY_CATEGORIES`. Entries carrying it are invalid, reported by the existing validation paths; no silent migration is added because the environment has no such entries and the category is being withdrawn.
- Add a canonical write-policy key `profile` with `auto`, `confirm` and `off`. Its default is `confirm`, so new profile facts are proposed for review rather than written silently.
- Tools accept `scope: "profile"` for upsert, read, delete, list and move. A read or list with no scope includes the profile library. Pending confirmation, the change log and undo carry profile scope.
- Dream reads the profile library into its catalog and may stage profile upserts and deletes as pending bundle proposals under the normal confirmation flow. The host prompt and dream prompt share one built-in description of the profile library (`src/library-descriptions.ts`) so both agents select it the same way.
- ADR-0020 is superseded: the persona distillation rule moves to the profile library's guidance, and the `user-profile` category is withdrawn.

## Rejected options

- **Keep `user-profile` as a category and hide it from the schema**: leaves the same routing ambiguity and still lets the category be written into every domain.
- **Make profile an untyped library**: the entry file, index renderer, change log and undo all rely on a category; a second format would add branches across every layer for no user-visible gain.
- **Default profile writes to `auto`**: profile content describes the user and must be reviewable; `confirm` matches that risk while still allowing `auto` per user choice.
- **Migrate old `user-profile` entries automatically**: no live entries exist and the category is withdrawn; a migration path would preserve a concept we are deleting.
- **Keep dream profile-blind**: the dream agent curates every memory library; leaving profile out made stale people facts invisible and forced profile writes through host-only upserts, so profile is included in the same read/propose path.

## Consequences

- One global library holds the person description, with its own capacity and write policy; global and domain libraries are unchanged.
- Snapshots written before this change lack a profile section; readers treat a missing profile section as empty, and a new snapshot carries it.
- The profile cannot be per-project by design; projects that need project-specific preferences keep using their self domain.
- `/dual-mem` status, show, log, search, config and doctor label the profile library explicitly; the existing pending/undo flows work without a new queue.
- Dream investigations, proposal tools, bundle transactions and pending review accept profile scope; profile proposals still require explicit user confirmation.
