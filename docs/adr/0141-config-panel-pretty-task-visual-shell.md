# ADR-0141 — Config panel follows the pi-pretty-task visual shell

## Background

ADR-0140 moved the dual-mem config editor onto the shared
`@mystery4f/pi-settings` model and renderer while preserving its old boxed
frame. The panel therefore worked, but its visual style stayed different from
the pi-pretty-task settings page used elsewhere in the same Pi session. The
owner asked for one shared visual language across both panels: the
pi-pretty-task settings shell is the reference.

## Decision

- Restyle `SettingsEditorPanel` in `@mystery4f/pi-settings/ui` to the
  pi-pretty-task settings visual language: an unboxed accent-bar title, a
  muted config-path subtitle, inverse tab pills, `▎` row focus markers, a
  fixed four-line detail block (divider, summary, provenance and spacer), and a
  space-indented key-guide / edit footer. Drop the outer border and title band.
- Keep the root content height stable across group tabs, including the All
  tab, so switching tabs never makes the overlay jump. Nested pages keep the
  full visible height.
- Leave the editor state machine, validation, save/discard behavior, hooks
  and dual-mem adapters unchanged. Dual-mem inherits the new shell through
  `@mystery4f/pi-settings`.
- Update the panel test expectations to the new visual markers and lock the
  shell with a shared-library renderer test.

This supersedes the framing wording in ADR-0140; its state-machine and
consumer decisions remain valid.

## Rejected options

- **Keep the old boxed frame in the shared library and fork a second
  renderer in dual-mem**: duplicates layout code and drifts again on the
  next panel change.
- **Change only dual-mem hooks to emulate the new look over the old
  renderer**: hooks cannot remove the border, change the header/tab layout
  or restyle the detail block without forking the renderer.
- **Change dual-mem config behavior at the same time**: mixes a pure visual
  alignment with behavioral churn; the state machine and existing tests stay
  untouched.

## Consequences

- Every host of `SettingsEditorPanel` receives the unboxed pretty-task-style
  shell, including dual-mem's `/dual-mem config` panel.
- The library README and renderer tests describe the same visual contract.
- Dual-mem's visible changes are limited to the shared shell; its config
  titles, hints, validation messages, save and backup behavior are unchanged.

## Acceptance links

- Shared shell and style: the `editor-render.ts` renderer and its editor test
  in the `m4f-pi-libs` repository.
- Dual-mem config panel shell and behavior: `test/unit/config-panel.test.ts`.
- Command-level panel interaction: `test/integration/command.test.ts`.

## Review

- Independent review by delegate runs `fc91cff6-34ec-41a4-befd-0ed253f195ed`
  (resumed as `4d1d40c6-142e-43d0-8268-d4c5d544c2e3`) over `m4f-pi-libs`
  `e8b863c..7584775` and `pi-dual-mem` `9aafe78..c16d13a`: approve, no
  blocking findings. Non-blocking notes: ADR wording called the detail block
  three lines instead of four (fixed above); `visibleRows < 5` can exceed the
  caller limit because the detail block needs four rows; nested pages now pad
  to `visibleRows` by design. `npm run verify` passed.
