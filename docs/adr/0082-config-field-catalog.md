# ADR-0082 — One config field catalog checked against the schema

> Superseded in part by ADR-0140: panel field metadata and draft editing now derive from the schema; `src/ui/config-document.ts` and its test were removed.

## Background

Adding one user setting still required edits in four hand-kept places: `pi-dual-mem.schema.json` (the canonical editor contract from ADR-0035), `defaultUserConfig` and the per-group `resolve*` bounds/enums in `src/config.ts`, and the `ROOT_FIELDS` table plus validators in `src/ui/config-panel.ts`. `test/unit/config-schema.test.ts` compared only top-level keys, so nested fields, bounds, enums and defaults could drift silently. Separately, `src/config-writer.ts` and `src/bundle-transaction.ts` each re-implemented the domain-name pattern and reserved-name check instead of using `src/domain-name.ts`, and the config panel kept its document-edit helpers inline, reachable only through the panel component.

## Decision

- Add `src/config-catalog.ts` as the runtime view of every config field: dotted path (including nested object fields and `*` dynamic map entries), kind, default (literal or context-dependent factory), bounds, enum values, pattern, required keys, label, panel group/order/page, validator and whether `defaultUserConfig()` writes it. `pi-dual-mem.schema.json` stays the canonical editor-facing contract per ADR-0035; this ADR adds a checked mirror, it does not replace ADR-0035.
- Extend `test/unit/config-schema.test.ts` to walk the schema recursively: every schema property, nested object property and dynamic map entry must be represented in the catalog (or be a container with represented descendants), every catalog path must resolve back to the schema, and types, bounds (`minimum`/`maximum`), `minLength`, `minItems`, `uniqueItems`, enums, patterns, required/`anyOf` shape and declared defaults must match. The schema's reserved domain-name list also includes `profile`, matching `src/domain-name.ts` and the parser.
- Generate `defaultUserConfig()` from the catalog, preserving the same object value and key order. `resolveConfig()` keeps its explicit per-group parsing and warning text, but reads field defaults, integer bounds and enum values from the catalog instead of repeating literals.
- Build the config panel's `ROOT_FIELDS` and text/integer validators from the catalog; panel labels, field order, group tabs, pages, fallback behavior and visible rendering stay unchanged. Domain-name validation remains one definition in `src/domain-name.ts`; `config-writer.ts` and `bundle-transaction.ts` call its shared issue classifier while keeping their existing error messages.
- Extract the config panel's document edits (`setPath`/`deletePath`, list/map mutations, detector rule updates, dream model and semantic provider edits) into `src/ui/config-document.ts` as deterministic in-place document helpers with direct unit tests. The panel keeps its key handling, draft state and rendering byte-identical.

## Rejected alternatives

- **Generate `pi-dual-mem.schema.json` from the catalog**: ADR-0035 keeps the schema as the canonical editor contract with hand-written descriptions and examples; generating it would move the source of truth and lose those descriptions.
- **Keep the panel table and only test top-level key parity**: nested fields, bounds and defaults would still drift independently in four places.
- **Replace the per-group resolvers with one generic resolver**: the resolvers carry field-specific warning wording, alias handling (`writePolicy.self`/`project`) and cross-field rules (`dream.nightly`/`sessionEnd` need `dream.model`) that a generic walker would have to re-encode; keeping them explicit while sourcing bounds/enums/defaults from the catalog preserves every warning.
- **Move panel mutation logic into the catalog**: document edits are UI-draft mechanics, not config schema metadata; a separate document module keeps both modules focused and directly testable.

## Consequences

- Adding a setting now means adding one catalog entry and its schema property; the schema parity test fails until both agree on nested coverage, bounds, enums and defaults.
- `defaultUserConfig()`, resolver bounds/enums and the config panel's root fields all follow the catalog, so a single field edit cannot leave the panel or defaults behind.
- Domain-name rules have one definition; writers and bundle validation keep their user-facing messages while sharing the check.
- Panel document edits are covered directly without rendering, while existing panel tests keep proving the visible layout, key handling and save flow.

## Acceptance links

- Catalog/schema parity and defaults: `test/unit/config-schema.test.ts`.
- Config resolution and defaults: `test/unit/config.test.ts`, `test/unit/config-fill.test.ts`, `test/unit/config-draft.test.ts`, `test/unit/recall-config.test.ts`.
- Panel behavior: `test/unit/config-panel.test.ts`.
- Domain-name validation consumers: `test/unit/domain-tool.test.ts`, `test/unit/bundle-transaction.test.ts`.
