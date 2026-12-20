# ADR-0045 — Pending review list and detail views

## Background

The existing `/dual-mem pending` workbench rendered a bundle as an inline expanded card. A two-operation bundle could occupy 16 rows while the default viewport was 10, and every card carried repeated counters, reason/description/content/diff paragraphs and fixed key hints. In practice one card could not be seen in full, the list was hard to scan and a selected item had no clear visual extent.

## Decision

- Keep one `PendingPanel` component and its host contract; add an internal `list` / `detail` view state instead of a new overlay.
- The default list view renders one compact row per item (at most two lines): state badge, title, and on the second line the important status detail, action/target/domain/category and bounded metadata. Reason, description, content, diff and baseline are not rendered in the list.
- `Enter`, `tui.select.confirm` and mouse double-click open a dedicated detail view. Detail sections are Summary, Reason, Evidence, Risks/quarantine, Operations and Decision; long text wraps and scrolls. `Esc`/`b`/`h`/`←` return to the list; `q` closes the panel.
- Remove the old inline expansion (`expandedCards`, the `d` expansion key, inline operation paragraphs and `[Enter expand]`). `d` has no alias.
- The list retains its existing single/multi-select behavior: `Space` marks a single item, `a` toggles all singles, `c` batch-confirms marked items, `x` batch-rejects marked items; `y`/`r` act on the current item. Batch and transaction semantics are unchanged.
- Card construction separates `stateDetail` (state/action failure text) from `quarantine` so one cannot overwrite the other. All untrusted card fields are sanitized with the pi-tui terminal-sequence and control-character helpers before rendering.
- List scrolling is per item, not per line; `↑/↓ N more` appears only when the list is windowed. Terminal height is read from `tui.terminal.rows` through the host; list defaults to 10 rows, detail to 16, with a minimum body height on short terminals.
- A live refresh keeps the detail scroll position when the item still exists and its revision is unchanged; a revision change invalidates the detail cache and clamps scroll; a disappeared item returns to the list with a neutral notice.
- Only the existing pi theme tokens (`accent`, `border`, `warning`, `error`, `success`, `muted`) and `bold` are used; no full-row background colour and no new dependency.
- The ReviewItem JSON layout, transaction engine, confirm/reject decision audit, blocked-action rules, empty-state and `Result:` messages are unchanged.

## Rejected options

- **Keep inline expansion**: it is the direct source of the unreadable card and duplicates what a detail view provides.
- **A separate overlay**: adds a second host/lifecycle contract and key routing; the existing editor-slot component already supports view switching.
- **A full-row `selectedBg` background**: would extend the theme whitelist and fake-theme contract without solving the hierarchy problem.
- **Keep `d` as an expansion alias**: conflicts with the existing dream-view panel where `d` means page-down and keeps two meanings for the same key.
- **Render long reason/content/diff in list rows**: cannot fit a useful list and hides key action/target information.

## Consequences

- The list can show at least four two-operation items in a normal 80-column terminal while remaining width-safe at 20/40/60/80/120 columns.
- The detail view is the only place long content is shown; it is scrollable and has a stable header.
- Tests cover list row limits, selection/highlight, detail open/close/scroll, refresh preservation, keyboard parity, batch actions, CJK/control-character sanitization, narrow and short terminals.
- ADR-0040's "vertical card workbench" panel layout is superseded by this ADR; its ReviewItem v2 data model and transaction decisions remain in force.
