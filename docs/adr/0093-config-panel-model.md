# ADR-0093 — Separate the config panel state machine from TUI rendering

> Superseded in part by ADR-0140: the state machine and renderer now live in `@mystery4f/pi-settings`; dual-mem keeps thin display-hook adapters.

## Background

`src/ui/config-panel.ts` combined two responsibilities in one class. The
state machine owned the page stack, root group tabs, cursor and edit buffers,
validation dispatch, draft document mutations, dirty tracking against the last
saved JSON, asynchronous save state, and cancel/discard semantics. The same
class also built every bordered line of the terminal frame: headers, tabs,
body rows, status rows, edit footer and viewport scrolling. Unit tests could
exercise page and edit behavior only by constructing a component with a fake
theme and calling `render()` between keys.

## Decision

- Add `src/ui/config-panel-model.ts` as the state machine for the config
  panel. It owns the page stack, cursor and edit state, root tab metadata
  derived from `CONFIG_FIELDS`, dirty tracking (`savedJson`), validation
  dispatch, save/close transitions and all draft mutations through
  `src/ui/config-document.ts`.
- Expose commands on `ConfigPanelModel`: `move`, `confirm`, `cancel`,
  `save`, `saveState`, `isDirty` and `handleInput` (which maps keybindings to
  those commands and page actions). Expose a small immutable-style
  `snapshot()` for rendering: current page, edit title/buffer, status text and
  tone, dirty flag and finished flag, plus `ensureVisible` for scroll clamping.
- `src/ui/config-panel.ts` keeps `Component.render`, width handling and the
  layout builders (header, tabs, body, status, footer and layout rows). It
  constructs one model, delegates `handleInput` to it, reads `snapshot()` in
  render and re-exports the panel option/result types for existing callers.
- `src/config-catalog.ts` remains the single config field metadata source per
  ADR-0082; the model derives root fields and validators from it, and
  `src/ui/config-document.ts` remains the only place draft document helpers
  live.
- Key bindings, rendered layout, hints, validation messages, unsaved marker,
  explicit save flow and two-step discard semantics stay byte-identical.

## Rejected alternatives

- **Extract render helpers into a separate renderer module first**: layout
  builders are already pure functions over a theme, page and draft document;
  the state machine was the coupling that made behavior tests depend on
  rendered strings, so it moves first.
- **Keep a separate mutable copy of panel state in the renderer**: two sources
  of truth would drift on edits, status and dirty marking; the renderer reads
  one snapshot per frame instead.
- **Move validation or root field metadata into the model's own table**:
  ADR-0082 keeps `config-catalog.ts` as the single source for field metadata
  and validators, and the schema parity test guards it. The model only derives
  the panel's ordered root view from it.
- **Let the model call the renderer directly**: the model reports changes via
  the existing `requestRender` hook and exposes a snapshot; rendering stays in
  the TUI component.

## Consequences

- Page-stack, edit-buffer, validation and save/discard behavior can be unit
  tested directly on `ConfigPanelModel` without themes or rendered strings,
  while `test/unit/config-panel.test.ts` keeps proving the visible layout and
  key flow.
- `config-panel.ts` is smaller and contains only TUI frame construction plus
  the thin `Component` adapter.
- Adding a config field continues through `config-catalog.ts`; adding panel
  behavior usually changes the model and adds a model test, with render tests
  covering layout effects.

## Acceptance links

- State machine commands, validation and save transitions:
  `test/unit/config-panel-model.test.ts`.
- Panel layout, key handling and close flow: `test/unit/config-panel.test.ts`.
- Draft document mutations: `test/unit/config-panel.test.ts`.
- Catalog and schema parity: `test/unit/config-schema.test.ts`.
