# ADR-0106 — Merge Syncthing conflict copies instead of skipping them

## Background

The data directory is shared between machines through Syncthing. When two machines write the same file at the same time, Syncthing keeps both versions: the winning file plus one or more `<name>.sync-conflict-YYYYMMDD-HHMMSS-<host>.<ext>` copies next to it.

The stores used to skip those copies when listing (`isSyncConflictName` in `src/host-file.ts`, applied in `src/review-store.ts`, `src/bundle-store.ts` and `src/entry-store.ts`). Skipping kept the pending panel clean but silently dropped whatever the losing copy contained: an observed bundle id had diverged into `refused` by policy on one machine and `rejected` by the user on the other, and another into `rev …:pending` confirmed at 12:23 and `rev …:applied` confirmed at 12:25. A skip would also have hidden a real conflict had the two sides disagreed about the outcome.

## Decision

- Add one shared module `src/store/sync-conflict.ts`:
  - `parseConflictName(name)` parses `<original>.sync-conflict-YYYYMMDD-HHMMSS-<host>.json|md` into `{ originalName, at, host }`.
  - `scanConflictCopies(dir, ext)` groups copies by the canonical file they belong to.
  - `mergeConflictCopies(dir, ext, codec)` is the one generic merge routine; each store supplies only a codec with `parse`, `compare` and `serialize`.
- Merge verdicts:
  - `identical` (same record content): delete the copy.
  - `merged` (same outcome class — confirmed, declined, withdrawn or pending — and same proposal signature, but metadata such as `by`, `revision` or `updatedAt` differs): write the record with the newer `updatedAt` back to the canonical path, delete the copy, and append a line `merged <copy file name>` to `decision.note` when the record carries a decision. A canonical record that already notes that copy name counts as identical, so a failed delete is retried without stacking note lines.
  - `conflict` (outcomes diverge, such as confirmed versus rejected, or the proposal content differs): touch neither file.
- Conflict state is derived from disk on every read, never stored in a separate state file. `/dual-mem pending` shows one row per conflicted id with state `conflict`; the row counts as pending work in the status summary, and `dual_mem_list_pending` / recall still treat it as not executable. In the panel, `y` keeps the canonical record and `r` keeps the newest conflict copy: the chosen record is written back to its canonical path (pending or history by status) and every copy of the group is deleted.
- Entry Markdown bodies are never merged: a copy whose entry content hash (name, type, description, body) matches is deleted on the next library write, anything else stays a conflict reported by `EntryStore.read()`, `doctor` and `/dual-mem conflicts`.
- Legacy active proposal bundles use the same comparator over their outcome class and bundle signature, merged while the review migration has not run.
- A failed merge (unreadable copy, write or delete error) leaves both files untouched and reports the path through the existing invalid listing.
- `doctor` and the new read-only `/dual-mem conflicts` command list unresolved conflicts across review files, legacy bundles and every entry library. Sidecar families that already merge by host (`usage-*`, `provenance-*`, `changes-*`, `dreams/activity`) are out of scope.

## Rejected options

- **Keep skipping conflict copies**: the losing side is dropped silently, including the case where the two machines disagree about the outcome.
- **Auto-pick a side when outcomes diverge**: picking confirmed or rejected for the user would apply or discard a decision nobody made on this machine; the conflict stays an explicit state the user resolves.
- **Store a conflict record in a sidecar file**: a second file in the Syncthing-shared directory creates new conflicts of its own; deriving the state from the copies on disk cannot drift.
- **Auto-merge entry Markdown bodies**: a line-level merge of two memory entries produces text nobody wrote; identical content is safe to dedupe, everything else needs a human.
- **Merge on every read**: read-only listings (`doctor`, recall, status bar) must never write; the merge runs only under the review or library lock.

## Consequences

- A decision made on either machine survives the sync: same-outcome copies collapse into one record with an audit line in `decision.note`.
- Diverging outcomes surface as a `conflict` row in `/dual-mem pending`, a status-bar count, a `doctor` finding and a `/dual-mem conflicts` line instead of a silent pick.
- Conflict copies no longer appear as `Unreadable review item file(s)` in the pending panel at any merge stage; only genuinely unreadable files or failed merges reach the invalid listing.
- Unit tests cover the shared merge module, the review store (identical, merged, conflict, read-only, failed merge, resolution, pending queue row), the legacy bundle store, the entry store, the pending panel, `doctor` and `/dual-mem conflicts`.
- `npm run verify` covers the change through typecheck, lint, the English gate, docs and command checks and the unit and integration suites.
