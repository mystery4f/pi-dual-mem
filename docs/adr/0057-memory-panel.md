# ADR-0057 — Interactive memory panel

## Background

Memory entries could only be inspected through `/dual-mem show` (plain text, read-only) and removed through the `dual_mem_delete` tool, which routes through `writePolicy`: in `confirm` mode it queues a pending write and in `off` mode it refuses. There was no interactive surface to browse all loaded libraries, inspect an entry body and delete an entry, unlike `/dual-mem pending`, `/dual-mem config` and `/dual-mem dream-view`.

## Decision

- Add the `/dual-mem memory` subcommand (with completion entry `memory`) that opens an editor-slot panel (`src/ui/memory-panel.ts`).
- The panel loads the same library scan as `/dual-mem show` (`readLibraryReports`), lists libraries in `global` → active shared domains (activation order) → `self` order with entry counts, and refreshes after each delete and on demand (`r`).
- Keyboard: ↑/↓ or j/k move, Enter opens the entry detail (metadata and body, scrolling with ↑/↓, PgUp/PgDn, mouse wheel, Esc returns to the list), d asks to delete the focused entry, y confirms and any other key cancels, r reloads, q/Esc closes. Mouse: click selects, click on the selected entry or a double click opens it, wheel scrolls.
- Delete confirmation happens in the panel (`Delete "<name>" from <library>? Press y to confirm`). Because the human pressed y in the panel, the panel deletes directly and ignores `writePolicy` — the same direct path as `/dual-mem undo` and `/dual-mem captures clear`. `writePolicy` still gates model-initiated writes through `dual_mem_delete`.
- The deletion sequence is shared with `dual_mem_delete` through `src/entry-delete.ts` (`deleteEntryFromStore`): call `EntryStore.delete()`, remove provenance, append the change log record for the location, clear the usage counter, then invoke the `onChanged` snapshot refresh hook. Both callers keep their own confirmation and result messaging.
- All panel text is sanitized for display (ANSI stripped, one line, clipped to the terminal width) and every rendered line stays within the terminal columns.

## Rejected options

- **Add a text command `/dual-mem delete <library> <name>`**: needs exact arguments, offers no browsing or body inspection before deleting, and duplicates the panel's confirmation.
- **Route panel deletion through `writePolicy` `confirm`**: the panel's own y confirmation is already explicit user consent; queueing a second approval in `/dual-mem pending` slows cleanup without adding safety.
- **Call the `dual_mem_delete` tool handler from the panel**: the handler returns tool-result text and applies `writePolicy`; a shared lower-level helper avoids duplicating store, provenance, log and usage cleanup while keeping the command and tool behaviors separate.

## Consequences

- `/dual-mem memory` appears in the usage line, completion, README.md, README.zh-CN.md, docs/scope-v3.md and the plugin skill.
- Deleting from the panel or through `dual_mem_delete` has the same filesystem effects: entry file removed, provenance entry cleaned, change log record appended under the current library, usage counter cleared, and the mounted snapshot refreshed.
- Tests: `test/unit/memory-panel.test.ts`, `test/integration/memory-panel-command.test.ts`.
