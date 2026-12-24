# ADR-0089 — One entry write path

## Background

The sequence for writing an entry — store write, provenance record, change-log append, usage formatting, refresh hook and result message — was copied into the tool upsert path (`src/tools/upsert.ts`), heuristic curation (`src/curate.ts`) and dream confirmation (`src/dream-run.ts`). Deletion was copied into `src/entry-delete.ts` and the dream delete path in `src/dream-run.ts`. The copies drifted:

- `dual_mem_upsert` formatted index capacity through `formatIndexCapacity` (percent, near-full and full hints) while curation and dream confirmation printed raw `${usage} / ${limit} characters`.
- Deletion formatting differed between the delete tool, the memory panel and dream confirmation: dream deletes included raw index usage, the shared delete helper omitted usage entirely, and their failure prefixes differed.
- Location labels were reimplemented in six helpers (`upsert.ts`, `curate.ts`, `dream-run.ts`, `dream-admission.ts`, `entry-delete.ts`, `move.ts`, `undo.ts`, plus `pending-reconcile.ts`), with variants such as `self`, `domain self`, `the self domain`, `global` and `global memory`.

Every new write surface had to copy the whole pipeline, including its failure tolerance: change-log append failures degrade to a message note, refresh-hook failures never fail a write, provenance and usage stores are best effort, and unexpected store errors become a single message.

## Decision

- Add `src/entry-write.ts` exporting `upsertEntry(store, location, proposal, options)`, `deleteEntry(store, location, needle, options)` and one `describeLocation(location)`.
  - `upsertEntry` owns the store upsert, provenance record (`source` defaults to `upsert`), upsert change-log append with the existing `The change log could not be written.` note on failure, `formatIndexCapacity` message construction, unchanged-write handling, best-effort refresh hook and the `Unexpected error while saving memory` wrapper.
  - `deleteEntry` owns the store delete, provenance removal, delete change-log append with the same note on failure, usage-counter deletion, `formatIndexCapacity` message construction, best-effort refresh hook and the `Unexpected error while deleting memory` wrapper.
  - Both return plain discriminated outcomes instead of tool-shaped results: success carries the canonical message plus the entry and index usage; failure carries the canonical message, optional code and candidates. Callers adapt those outcomes to their own tool or pending-result shapes.
  - The module depends on narrow structural store/provenance/change-log/usage interfaces so unit tests can exercise it with fake stores and no filesystem.
- `describeLocation` is the single label mapping: `profile` → `profile`, `global` → `global`, `self` → `domain self`, any shared domain → `domain <name>`. All listed call sites import it instead of keeping local copies, including `tools/upsert.ts`, `curate.ts`, `dream-run.ts`, `dream-admission.ts`, `tools/move.ts`, `undo.ts`, `pending-reconcile.ts` and the delete path.
- `src/tools/upsert.ts`, `src/curate.ts`, `src/dream-run.ts`, `src/tools/delete.ts`, `src/commands/memory.ts` and `src/dream-admission.ts` route through the new module. `src/entry-delete.ts` is removed; the delete tool and memory panel call `deleteEntry` directly.
- The drifted usage text is unified to the richest existing format, `formatIndexCapacity`, everywhere an entry write or delete reports index usage. Success wording keeps the richer upsert suffix distinction (`Already saved; no changes written.` for unchanged writes, `This change takes effect in a new session or after compaction.` otherwise). Failure wording is unified to the richer `Not saved in <label> (<category>). <reason>` and `Not deleted from <label>. <reason>` forms.
- Moving entries keeps its own pipeline (`moveEntryBetween`, move provenance, move change log, move usage) because it is a two-store transaction rather than an entry upsert or delete, but it uses the shared `describeLocation` label. Undo keeps its own compensating-record writes and only shares the label helper.

## Rejected alternatives

- **Keep three upsert copies and align strings by hand**: the next write surface could still drift on capacity formatting, change-log tolerance or location labels, and the raw usage format bug would reappear whenever a copy was made.
- **Return tool-specific result objects from the shared module**: curation and dream confirmation need `PendingToolResult` while tools need their own details; a plain outcome lets each caller map fields without sharing UI shapes.
- **Make provenance, usage or refresh failures abort the write**: current behaviour treats sidecars as observational; making them fatal would fail writes that already saved the entry file.
- **Add a shared move pipeline in the same change**: move has different atomicity, provenance and change-log semantics and is not one of the duplicated upsert/delete pipelines; only its location label moves to the shared helper.
- **Change deletion to omit usage**: dream deletes already reported usage and the capacity text is useful in every delete surface; omitting it would preserve the drift.

## Consequences

- One module owns entry upsert and delete side effects, failure tolerance, capacity formatting and location labels.
- `test/unit/entry-write.test.ts` covers canonical labels, added/replaced/unchanged upserts, provenance and change-log records, capacity formatting including near-full and full hints, change-log/refresh failure tolerance, canonical failures with candidates, unexpected errors and delete side effects through fake stores.
- `test/unit/tool.test.ts`, `test/integration/curate.test.ts`, `test/integration/dream.test.ts` and the memory-panel tests keep proving caller-level behavior and messages; the delete helper module `src/entry-delete.ts` no longer exists.
- Future write surfaces start from `upsertEntry`, `deleteEntry` and `describeLocation` instead of copying a pipeline; changes to write messages or failure tolerance belong in `src/entry-write.ts`.
