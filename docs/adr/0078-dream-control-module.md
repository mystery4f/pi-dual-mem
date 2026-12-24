# ADR-0078 — Dream control module

## Background

`src/index.ts` kept the four `/dual-mem` dream lifecycle command actions inline inside the extension closure: `dream` (manual run entry), `dreamSay` (live steer), `dreamRetry` and `dreamReset`. Each action called `ensureConfig()`, resolved the current project capture bucket, and reset additionally loaded shared project state, checked the leader gate, started or ensured the coordinator, and opened the durable runtime to reset the project conversation. The closure mixed this command behavior with registration and store assembly, and the four actions were reachable in tests only through the full extension factory with real stores and runtime wiring.

The dream runtime and trigger machinery already live in `src/dream-runtime.ts` and `src/dream-triggers.ts`; those modules own opening the durable runtime, coordinator leases, nightly and session-end schedulers and the manual run queue. This change isolates only the command action layer above them.

## Decision

- Add `src/dream-control.ts` exporting `createDreamControl(deps)`, which returns the four action handlers: `dream`, `dreamSay`, `dreamRetry` and `dreamReset`.
- The module takes every assembled dependency explicitly:
  - settings/config through `ensureConfig` and the resolved `userConfigPath` string;
  - stores and readers through the capture project resolver, the dream journal loader and the shared project-state store;
  - the dream runtime instance (`isRunning`, `steer`, `open`);
  - trigger callbacks (`startManualDream`, `ensureCoordinator`), the leader gate (`holdsLease`), a `notify` callback, the clock and the coordinator TTL.
- The module does not import pi core and does not read settings files itself: it never calls `loadConfig`, `userConfigPath` or a durable journal reader directly. Its minimal structural context (`cwd` and `sessionManager.getSessionId()`) accepts pi's command context without an import.
- `src/index.ts` stays the assembly point and keeps runtime and trigger wiring (nightly/session-end triggers, coordinator lease, dream runtime construction). It creates the dream control object once and passes its handlers straight into `registerMemoryCommand`; no compatibility re-export is left behind.
- All four actions keep identical observable behavior: same notification text and severity, same config and project resolution, same journal outcome check (`failed` or legacy `skipped`), same coordinator start and heartbeat TTL check, same runtime open/reset/close sequence.
- New unit coverage in `test/unit/dream-control.test.ts` calls the four handlers through the module seam with mocked config, project resolver, journal loader, project-state store, runtime, triggers and notify callback. Existing integration tests keep covering the real wiring.

## Rejected alternatives

- **Leave the callbacks inline in `src/index.ts`**: the extension closure keeps growing and the four actions stay testable only through the full factory with real stores; reset's gate, state, coordinator and runtime sequence cannot be exercised cheaply in isolation.
- **Extract the whole extension lifecycle**: moving runtime and trigger assembly (coordinator lease, nightly/session-end schedulers, manual request queue, runtime opener, snapshot and panel wiring) into one module would mix command actions with construction and scheduling machinery that already has its own modules, and would turn the entry point into a thin shell with no single assembly point. Trigger and runtime assembly stay in `src/index.ts`; this module owns the action layer only.
- **Pass full pi contexts and core helpers into the module**: importing pi types or calling `loadConfig`/`userConfigPath` inside `dream-control.ts` would couple the actions back to the host and settings files, and force unit tests to provide a full host context and config files.
- **Keep a compatibility barrel or re-export the old inline handlers from `src/index.ts`**: that would leave two import paths for the same actions and hide which module owns them; the wiring calls the new module directly.

## Consequences

- `src/index.ts` shrinks and keeps registration, trigger/runtime assembly and thin handler wiring for the dream command actions.
- Action behavior is covered directly through explicit mocked dependencies, while existing integration tests continue to prove the real wiring and notifications.
- Future changes to steer routing, retry journal checks or reset coordination live in `src/dream-control.ts` and must name any new dependency in `DreamControlDeps`.
- `npm run verify` covers typecheck, lint, English checks, docs checks and the unit and integration suites.
