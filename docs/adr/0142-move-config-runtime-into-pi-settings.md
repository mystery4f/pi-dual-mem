# ADR 0142: Move generic config runtime into pi-settings

- Status: accepted
- Date: 2027-01-02

## Context

ADR 0140 moved the draft editor model and renderer into `@mystery4f/pi-settings`, but `pi-dual-mem` still keeps `config-catalog.ts` (a hand-written mirror of the JSON Schema), a large resolver with generic type/range checks, and `config-writer.ts` with generic file-lock, backup, default filling and atomic-write logic. The schema already describes defaults, ranges, enums and required shapes; the parallel catalog drifts and forces test parity checks.

## Decision

- Adopt `@mystery4f/pi-settings` schema-driven config storage (ADR 0003 in m4f-pi-libs).
- Delete `src/config-catalog.ts`. Runtime defaults, enums and ranges come from `pi-dual-mem.schema.json`; validators move to a small `src/config-validators.ts`, and schema/default helpers live in `src/config-schema.ts`.
- Keep business logic in `pi-dual-mem`: domain name/rule validation, detector matching, project-layer key filtering, nightly/dream/semantic cross-field rules, warning wording, config panel hooks and domain operations.
- Replace duplicate file I/O in `config-writer.ts` with library calls while preserving existing `MemoryResult` codes and message wording. Re-export the generic file-lock module from the host so existing imports and stores stay unchanged.
- Acceptance contract remains existing tests plus new tests for schema-derived defaults/validation and library-backed config file behavior.

## Consequences

- The field catalog and parity test are retired; the schema is the only field table.
- Generic atomic writes, locks, corrupt-file fallback, defaults and schema validation have one implementation in `@mystery4f/pi-settings`.
- The host shrinks to schema adapters and dual-mem business rules.
