# ADR-0097 - Extract the pending panel interaction state machine

## Background

`src/ui/pending-panel.ts` packed the pending review interaction state and the
terminal frame renderer into one class. The class kept 36 mutable fields:
data-source caches, the cursor and list scroll flags, detail view mode and
detail scroll, filter query/draft/backup and editor flag, marks and action
overrides, the reject-reason flow, refresh/busy/finished flags, result and
notice text, plus render bookkeeping. Layout builders were already pure, but
filter edits, cursor clamping, reject flow steps, refresh transitions and
action outcomes all mutated fields directly next to render code. Testing a
transition required constructing the component with a fake theme and reading
rendered frames, or going through the full panel.

ADR-0084 already moved the list/detail scroll math into the pure
`src/ui/list-detail-scroll.ts` module. The remaining interaction transitions
were still coupled to rendering.

## Decision

- Add `src/ui/pending-panel-state.ts` as the headless interaction state machine
  for the pending review panel. `PendingPanelState` owns:
  - cursor key, list scroll start, manual-scroll/centre flags and the
    list-window result applied from rendering;
  - list/detail view mode, open detail card key and detail scroll, with detail
    scrolling delegated to ADR-0084's `scrollDetailBy`/`scrollDetailTo` bounds;
  - filter editor state (`filterInput`, draft, backup, committed query) and
    draft edits, commit, cancel, clear and backspace transitions;
  - reject-reason flow state (`code` -> `note`), code selection, note edits,
    skip/cancel/submit and rejection input composition;
  - multi-select marks, per-card action overrides and source-refresh pruning;
  - refresh flags (`refreshInFlight`, `refreshError`), busy flag,
    single/batch action results, missing-detail notices and finished state.
- The model is pure of the pi TUI, themes, timers and I/O. Transitions take
  plain inputs (card keys, counts, already-cleaned text, total/visible detail
  lines) and report whether state changed or rendering is needed. It does not
  implement scroll window math; detail bounds call the shared ADR-0084 module
  and list-window resolution stays with `resolveListWindow`.
- `src/ui/pending-panel.ts` keeps `Component.render`, width and terminal
  layout, status/hint/reject frame builders, card sanitization and display
  resolution, mouse target bookkeeping, card filtering, key-to-command
  mapping, and the refresh/done timer side effects. Every state mutation goes
  through `PendingPanelState`; public panel getters delegate to it. The panel
  passes visible card keys/counts into model transitions and applies the
  resolved list/detail window results back to the model.
- Key bindings, hint grouping (cursor actions separate from multi-select
  actions), reject picker wording, filter behaviour, refresh error prefix,
  result strings, auto-close rules and layout heights stay byte-identical.
  `src/ui/pending-panel-format.ts` and `pending-panel-detail.ts` remain the
  rendering helpers.

## Quirks preserved

- Moving the cursor wraps around the visible filtered list and re-centres it;
  a mouse click focuses a card without re-centring.
- Manual list scrolling clamps to `count - 1` and switches to manual mode even
  when the resulting start does not change.
- Filter edits update the live query on each keystroke, cancel restores the
  pre-edit query, Ctrl-U clears the draft and query while keeping the editor
  open, and the draft clips at 120 characters.
- Reject notes clip at 200 characters, trim on submit, and an empty note is
  omitted from the rejection input. Skipping reason selection passes
  `undefined`; submitting an empty note step passes an empty rejection object.
- A missing detail card during refresh switches to list mode with the
  "no longer available" notice and resets detail scroll; a revision change
  clamps detail scroll to the new line count.

## Rejected alternatives

- **Move rendering helpers into a second module first**: frame builders and
  card display helpers are already pure; the mutable interaction fields were
  what forced behaviour tests through `render()`, so the state model moves
  first.
- **Reimplement scroll clamping inside the state model**: ADR-0084 owns the
  one list-detail scroll model. The state model calls its detail scroll
  helpers; list window resolution continues through `resolveListWindow`.
- **Use an immutable reducer with a global store**: the panel is a single
  `Component` instance with command-style key mapping and timer side effects.
  A small stateful model with explicit transitions mirrors the existing
  `ConfigPanelModel` pattern and keeps the adapter thin without adding a store
  layer.
- **Move card sanitization, filtering and rendering into the model**: those
  derive display output from untrusted review items and the theme; the model
  only receives keys, counts and cleaned text so it stays independent of the
  pi TUI.

## Consequences

- Cursor/scroll, filter, reject-flow, mark/override, refresh and result
  transitions can be tested directly on `PendingPanelState` without a fake
  theme or rendered frames.
- `pending-panel.ts` keeps layout and input mapping and reads model getters in
  render; adding interaction behaviour usually changes the model and adds a
  model test, while render tests cover layout and key flow.
- `test/unit/pending-panel-state.test.ts` proves the model transitions, and the
  existing panel, workbench, card and integration tests keep proving visible
  panel behaviour end to end.
- `npm run verify` covers typecheck, lint, English and docs checks, and the
  unit and integration suites.

## Acceptance links

- State transitions without rendering: `test/unit/pending-panel-state.test.ts`.
- Panel keys, layout and action flow: `test/unit/pending-panel.test.ts`.
- Overlay workbench, hint grouping and filter behaviour:
  `test/unit/pending-panel-workbench.test.ts`.
- Card and reject-picker rendering: `test/unit/pending-panel-cards.test.ts`.
- End-to-end panel behaviour: `test/integration/pending-bundle-panel.test.ts`.
- Shared list-detail scroll bounds: `test/unit/list-detail-scroll.test.ts`.
