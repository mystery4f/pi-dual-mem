# ADR-0084 — One list-detail scroll model for both UI panels

## Background

The memory panel (`src/ui/memory-panel.ts`) and the pending review panel
(`src/ui/pending-panel.ts`) both show a scrollable list that opens a scrollable
detail view. Each panel carried its own copy of the same scroll model:

- list window resolution, including focus-follow placement and the
  `↑ N more` / `↓ N more` markers;
- detail window derivation, including the `↑ N lines above` /
  `↓ N lines below` markers and the `start–end/total` position label;
- detail scroll clamping and the 200-row step cap;
- the loop that places markers around the visible slice while recording mouse
  target lines.

The two copies had already diverged in ways that were deliberate but invisible
at the call site. The memory list is a fixed line page: every display line
(including library headers) is one row, two rows are held back for markers, and
a stale scroll start is clamped to the last full page. The pending list is a
flow of variable-height cards: whole cards are packed into the budget, a card
is never split, the cursor can be centred, and a card taller than the budget
keeps the legacy empty-slice behaviour under focus policies. Both panels also
compute detail windows identically. A change to marker wording, scroll
clamping or focus placement had to be made twice, and the second copy could
silently keep the old behaviour.

`src/ui/layout.ts` already shared frame assembly (`assembleSections`,
`clampToTerminal`, `contentBudget`, width clipping). It did not own any
scroll or list-detail logic.

## Decision

- Add one pure module, `src/ui/list-detail-scroll.ts`, that owns the list-detail
  scroll model for both panels:
  - `resolveListWindow` resolves a row window from row count, row heights,
    budget, focus index and previous scroll start. It supports the fixed
    line-page policy (`follow` + `markerRows: 2` + `fullLastPage`) used by the
    memory list and the variable-height flow policies (`center`, `top`,
    `manual`) used by the pending list. It returns `{ start, end, total,
    windowed, overBudget }`.
  - `resolveDetailWindow` derives `{ start, end, visible, windowed, maxScroll,
    scroll }` from total lines, budget and requested scroll, clamping the
    scroll once for both panels.
  - `scrollDetailBy` and `scrollDetailTo` own relative and absolute detail
    scrolling, including the `MAX_DETAIL_SCROLL_STEP` cap.
  - `scrollMarkers` owns the marker counts and wording for the three variants:
    memory list (`more above` / `more below`), pending list (`more`), and the
    detail view (`lines above` / `lines below`).
  - `buildScrollBody` assembles the visible body: above marker, each row's
    lines, optional divider between rows, below marker, and absolute mouse
    target lines. Panels supply render callbacks for their own chrome and
    styling, so the module never imports the pi TUI.
- `memory-panel.ts` uses `resolveListWindow` with the `follow` policy and
  `fullLastPage`, and uses `buildScrollBody` for both its list and detail
  bodies.
- `pending-panel.ts` uses `resolveListWindow` with `center` / `top` / `manual`
  policies and `buildScrollBody` for both bodies. `manualScroll`,
  `centerCursor` and `listScrollStart` remain panel state; the module only
  computes the resulting window.
- Status and hint line content stays panel-specific (each panel has its own
  wording and styling); their placement in the frame continues to go through
  `layout.ts`'s `assembleSections` / `clampToTerminal`.
- Rendered output, key bindings, colours and hints do not change. In
  particular the ADR-0076 rule that cursor actions and multi-select actions
  stay in separate hint groups is untouched: hint assembly is not moved or
  reworded.

## Quirks preserved

These behaviours look accidental but existing frames and tests depend on them,
so the shared model reproduces them exactly:

- The memory list holds back two rows for markers even when only one side
  overflows, and clamps a stale start to a full last page instead of showing a
  one-line page.
- The pending list lets the body exceed the budget by the marker rows because
  markers are not reserved there; the memory list does reserve them.
- A single pending card taller than the budget produces an empty focus-driven
  slice (the below marker still counts every card), while a manual page always
  shows that card alone.
- Detail windows do not reserve marker rows: a windowed detail body may be two
  rows taller than its budget, and `clampToTerminal` still trims the frame when
  the terminal height is known.

## Rejected alternatives

- **Leave the two copies and only share marker string helpers**: the window
  policies, clamping and target-line bookkeeping would still drift; the
  duplicated detail math would continue to be copied whenever a panel changes.
- **One rigid `resolveWindow` with no policy switch**: the memory list and the
  pending list genuinely differ (fixed line page vs variable-height card flow).
  Forcing one policy would either split pending cards or change memory paging;
  an explicit policy is smaller than two near-identical functions.
- **Move full frame assembly into the new module**: `layout.ts` already owns
  frame sections and terminal clamping, and panels have different chrome,
  colours and status blocks. The new module stays behind a pure row/body API.
- **Move status and hint text into the module**: the wording and styling are
  panel contracts (ADR-0076's grouped key hints in particular) and have no
  shared shape beyond being wrapped strings.

## Consequences

- One implementation of window resolution, focus-follow, detail windowing,
  scroll clamping and marker placement; both panels call it.
- `test/unit/list-detail-scroll.test.ts` covers the pure model without a fake
  TUI: fixed pages, variable-height flow, center/top/manual policies, legacy
  oversized-card quirks, detail clamping, the detail step cap, all marker
  variants and body/target assembly.
- Existing `test/unit/memory-panel.test.ts`, `test/unit/pending-panel.test.ts`,
  `test/unit/pending-panel-workbench.test.ts`,
  `test/unit/pending-panel-cards.test.ts` and
  `test/integration/pending-bundle-panel.test.ts` keep proving the rendered
  panel behaviour end to end.
- A future marker wording or scroll-bounds change belongs in
  `list-detail-scroll.ts`; a panel should only choose a policy and supply its
  row renderer.
