# ADR-0111 — Entry lifecycle fields, injection retirement and trash instead of hard delete
## Background

Phase 3 of the product direction adds entry lifecycle states. Entries need to expire, be superseded by a newer entry, and stop being injected once they are long unused, without ever silently losing data. Deleting an entry currently removes the file, which leaves no way back.

## Decision

- Entry frontmatter gains two optional keys: `supersedes` (name of the same-library entry this entry replaces) and `validUntil` (`YYYY-MM-DD`, UTC). A malformed `validUntil` makes the file invalid, as any unknown key does today.
- `lastUsed` is never stored in entry frontmatter. It is derived from the usage sidecar (`lastUsedAt`, already merged across hosts); writing it into the synced Markdown would let a stale copy overwrite a newer value. `/dual-mem status` shows it read-only.
- A new pure module `src/entry-lifecycle.ts` computes why an entry retired: `expired` (`validUntil` before today UTC), `superseded` (another entry's `supersedes` names it), or `stale` (last activity, `max(lastUsedAt, createdAt)`, older than `LIFECYCLE_STALE_AFTER_DAYS = 180` days).
- Retired entries stay on disk and stay searchable; only the injection seam (`collectSections`) filters them out, and the withheld count is reported as an injection warning, never silently dropped.
- Deletion moves the entry file to a sibling `trash/` directory of its library (`<library-root>/trash/<UTC timestamp>-<slug>.md`) with content unchanged. `src/trash.ts` lists, restores (refusing to overwrite an existing entry) and purges. `/dual-mem trash [list|restore <name>|purge]` covers all resolved libraries; `purge` asks for confirmation.

## Rejected options

- Storing `lastUsed` in frontmatter: the value would be overwritten by Syncthing between hosts instead of merged.
- A new "unconfirmed" entry state: pending proposals already never reach the injection index; an entry on disk is confirmed by definition.
- Soft-delete flag in frontmatter (`deleted: true`): entries would keep occupying listings and search; a separate trash directory keeps the active library clean and makes restore explicit.
- Deleting entries outright: violates the zero-silent-loss acceptance signal.

## Consequences

- Existing entries without `supersedes` / `validUntil` behave exactly as before until they pass the 180-day stale threshold.
- Search and read still find retired entries; only injection skips them.
- Restoring a trashed entry is manual via `/dual-mem trash restore`; nothing purges automatically.
- Replacement upserts preserve an existing entry's `supersedes` / `validUntil` when the input omits them, so a routine content edit never silently clears lifecycle fields.
- Restore holds the library lock and links the trashed file into `entries/` without overwriting (`EEXIST` becomes a conflict), closing the check-then-rename race.
- Known limitation: a bundle transaction rollback restores `entries/` from its snapshot but does not clean up trash files created by deletes inside the failed bundle; those copies remain until the next purge.
