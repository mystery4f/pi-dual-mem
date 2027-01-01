# ADR-0140 — Schema-driven config editor from @mystery4f/pi-settings

## Background

ADR-0082 kept `pi-dual-mem.schema.json` as the editor-facing contract and
`src/config-catalog.ts` as a checked runtime catalog, while ADR-0093 split the
local config panel into `ConfigPanelModel` and a TUI renderer. The model and
renderer still duplicated generic schema-driven page navigation, list/map
field editing, validation, dirty tracking, save/discard and line framing that
another plugin needs too. Generic container editing belongs in the shared
`@mystery4f/pi-settings` package (ADR 0002 in `m4f-pi-libs`) rather than in a
second copy kept here.

## Decision

- Depend on `@mystery4f/pi-settings` at exact version `0.1.0` and use its
  schema reader and draft editor from the UI layer.
- Keep `pi-dual-mem.schema.json` as the canonical editor contract and add the
  collection annotations the shared reader recognizes: groups and order,
  labels, summaries, controls (`list`, `map`, `object`, `checklist`), item/key
  nouns, validators, add templates, remove-when-empty and nullable objects.
- Add `src/ui/config-schema.ts` as the schema-reader adapter: it loads the
  repository schema and supplies the existing domain, hostname, time and
  positive-integer and non-empty validators.
- Replace the local `ConfigPanelModel` implementation with an adapter over
  `SettingsEditorModel`; replace the local renderer with a `ConfigPanel` shell
  over `SettingsEditorPanel`. The adapter keeps the existing exported names,
  key bindings, titles, hints, banners, root/map values, dirty/save/discard
  semantics and backup path result shape.
- Delete `src/ui/config-document.ts` and its unit test;
  draft edits now live in `@mystery4f/pi-settings/ui`. ADR-0082 and ADR-0093
  remain as history and are superseded in part by this decision.
- `src/config-catalog.ts` remains the runtime defaults, validation and resolver
  source described by ADR-0082; panel metadata is no longer read from it.

## Rejected options

- **Keep the local model and renderer**: leaves two schema-driven editors with
  divergent behavior and forces future plugins to copy the same state machine.
- **Drive the panel from `config-catalog.ts`**: the catalog is a runtime
  defaults/validator table, not the canonical editor description; the schema
  is already the documented editor contract.
- **Copy the editor into a second internal module**: hides the reuse problem
  and still duplicates list/map/checklist navigation.
- **Rewrite the panel behavior while migrating**: would turn a refactor into a
  visible UI change; existing panel and model tests stay as the acceptance
  contract.

## Consequences

- Adding or changing a config field's editor behavior now updates its schema
  annotation first; the shared reader and editor render the page.
- `ConfigPanelModel` and `ConfigPanel` stay as thin, dual-mem-specific display
  adapters so commands, tests and backup/discard behavior do not change.
- The local draft-document helper module is gone; every draft mutation uses
  the shared library helpers.
- Existing panel tests, model tests and schema parity tests continue to cover
  the visible layout, validation, save flow and catalog drift.

## Acceptance links

- Panel layout, key handling and save flow: `test/unit/config-panel.test.ts`.
- State machine commands and validation: `test/unit/config-panel-model.test.ts`.
- Schema annotations and catalog parity: `test/unit/config-schema.test.ts`.

## Review

- Independent review of the diff against `51c7b5a` (delegate run `5c838598-67a5-4543-961d-c20cc4ff5603`) found one blocking title regression: the detector detail header lost `/ <name>` under the shared renderer. Fixed in `src/ui/config-panel.ts` and covered by `test/unit/config-panel.test.ts`.
- Earlier review notes (`5f434e81-d5b7-42cd-be95-1753b7bbe59b`): save error prefix, definitions/aliases map nouns, detector add template, empty-OS removal, semantic provider args title, ADR validator list and parent cursor clamp were fixed before approval; `npm run verify` passes.
