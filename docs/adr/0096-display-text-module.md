# ADR-0096 — One display-text module for clipping, one-lining and truncation

## Background

Display-text handling was re-implemented on almost every surface that renders
or bounds untrusted text:

- `src/ui/layout.ts` owned `clipWidth`, and `src/ui/pending-panel-format.ts`
  carried `clipCell`, a byte-for-byte copy of it. Both clip styled text to a
  terminal width with a Unicode ellipsis.
- `src/ui/pending-panel-format.ts` flattened untrusted text with
  `sanitizeDisplayText` plus `oneLine`: terminal sequences and control
  characters are stripped, explicit newlines are preserved, whitespace around
  newlines collapses to one space, and internal spacing is kept.
- `src/doctor.ts` had a different `oneLine`: it collapses every whitespace run
  and truncates to a character budget with an ASCII `...` suffix.
- `src/review-store.ts` had a third `oneLine`: it replaces line breaks with
  spaces, trims, and deliberately leaves other spacing and control characters
  for `safeField` to scrub.
- `src/recall.ts` had `truncate`: a character budget with a Unicode `…` counted
  inside the budget.
- `src/dream-journal.ts` had `truncateJournalText`: a character budget with an
  ASCII `...` counted inside the budget, plus a hard clip when the budget is
  too small for the suffix.

The three one-line variants and the two truncation variants differ in
behaviour that rendered output and stored journals depend on, but their shared
primitives were copied rather than named. A width or ellipsis change had to be
made on each surface.

## Decision

- Add `src/display-text.ts` as the single owner of display-text primitives:
  - `clipWidth(text, width)` clips styled text to terminal display columns with
    a Unicode `…` and a minimum width of one column. Wide CJK characters and
    emoji are measured by display width, never code units, and a wide glyph is
    never split.
  - `sanitizeDisplayText(text)` normalizes CRLF/CR to LF, strips terminal
    sequences, replaces remaining control characters with spaces and preserves
    explicit line breaks.
  - `oneLine(text, { sanitize, whitespace })` flattens text. The explicit
    whitespace policies preserve the three existing behaviours:
    `collapse` turns every whitespace run into one space (doctor),
    `line-breaks` collapses whitespace around newlines only and keeps internal
    spacing (pending review and memory panels), and `newlines` replaces line
    breaks with spaces and keeps other spacing (review store). `sanitize`
    applies `sanitizeDisplayText` first for untrusted panel fields.
  - `truncate(text, maxChars, { ellipsis, clipWhenNoRoom })` shortens by
    `String#length` with the suffix counted inside the budget. The default
    Unicode `…` covers recall; `ellipsis: "..."` covers doctor and the dream
    journal; `clipWhenNoRoom` covers the journal rule that a budget at or below
    the suffix width returns a bare prefix (and a non-positive budget returns
    an empty string).
- Move every listed caller onto the module:
  - `src/ui/layout.ts` no longer defines `clipWidth`; the config, memory and
    pending panels import it from `src/display-text.ts`.
  - `src/ui/pending-panel-format.ts` deletes `clipCell` and keeps a thin
    `oneLine` policy wrapper that delegates to the module with
    `{ sanitize: true, whitespace: "line-breaks" }`.
  - `src/doctor.ts` keeps its local `oneLine(text, limit)` signature as a thin
    wrapper over `oneLine(..., { whitespace: "collapse" })` plus
    `truncate(..., { ellipsis: "..." })`; `sanitizeMessage` still redacts
    after flattening and truncation.
  - `src/review-store.ts` keeps its local `oneLine` as a thin wrapper with
    `{ whitespace: "newlines" }`.
  - `src/recall.ts` uses `truncate` with its default Unicode ellipsis.
  - `src/dream-journal.ts` keeps the exported `truncateJournalText` signature
    and delegates to `truncate(..., { ellipsis: "...", clipWhenNoRoom: true })`
    so journal callers and stored formats are unchanged.
- `sanitizeDisplayText` moves to `src/display-text.ts` as well; pending and
  memory panel modules import it from there instead of through the pending
  formatting module.

## Rejected alternatives

- **Keep `clipCell` as an alias re-exported from `pending-panel-format.ts`**:
  a second public name for the same function keeps the old dependency edge and
  makes it unclear which module owns clipping.
- **Make `truncate` measure display width everywhere**: recall and journal
  budgets are character budgets stored and tested as `String#length`; changing
  them to terminal columns would shorten CJK and emoji text differently and
  change existing output. Width clipping stays a separate `clipWidth`.
- **Give `oneLine` one whitespace algorithm**: review relies on preserving
  internal spacing while flattening stored summaries, pending fields strip
  controls and collapse around line breaks, and doctor collapses all
  whitespace. Folding them into one algorithm would change at least one
  surface's rendered text.
- **Normalize every ad-hoc ellipsis helper in the repository**: helpers such
  as `baselineSummary`, `ReviewStore.safeField` and `memory-card.firstLine`
  have different suffix conventions (the ellipsis may sit outside the stated
  budget, or control scrubbing happens first). They are not copies of the
  listed primitives; only the callers in scope move.

## Consequences

- Terminal-width clipping, one-line flattening and character-budget
  truncation have one implementation each, with the genuine per-surface
  differences expressed as explicit options at the call site.
- Rendered panel text, doctor findings, recall lines, review summaries and
  dream-journal stored text stay identical, including the Unicode versus ASCII
  ellipsis conventions and the journal hard-clip edge cases.
- `src/display-text.ts` is the place to change width handling, control
  stripping or suffix policy; a new surface should call it instead of copying
  a `slice`-and-ellipsis expression.
- `test/unit/display-text.test.ts` covers fitting text, width clipping,
  ANSI-styled input, CJK and emoji widths, fractional and non-positive widths,
  all three one-line policies and every truncation boundary.

## Acceptance links

- Shared primitives and edge widths: `test/unit/display-text.test.ts`.
- Panel rendering and sanitization: `test/unit/pending-panel.test.ts`,
  `test/unit/pending-panel-cards.test.ts`, `test/unit/memory-panel.test.ts`.
- Doctor report text: `test/unit/doctor.test.ts`.
- Recall and journal truncation: `test/unit/recall.test.ts`,
  `test/unit/dream-journal.test.ts`.
