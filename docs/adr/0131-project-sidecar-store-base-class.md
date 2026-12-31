# ADR-0131 — One base class for project sidecar stores

## Background

ADR-0090 put the read/write plumbing of project sidecar JSON files into one module, `src/project-sidecar.ts`, but each store still carried its own copy of the shell around it: a `dataDir` field, a `configure(dataDir)` setter, a `pathFor(projectKey)`, a `load(projectKey)` that calls `readSidecar` with the store's parser, and an `update` that calls `updateSidecar` with the same parser. Four stores — `DreamProjectStateStore` (`src/dream-state.ts`), `DreamProjectActivityStore` (`src/dream-activity.ts`), `NightlyScheduleStore` (`src/dream-nightly.ts`) and `SessionEndDreamStateStore` (`src/dream-session-end.ts`) — repeated those lines, and their `project-sidecar` imports listed `readSidecar`/`updateSidecar`/`writeSidecar` by hand even when the class never called them.

## Decision

- Add `ProjectSidecarStore<T>` to `src/project-sidecar.ts`: it owns `protected dataDir`, the path segments, the parser, `configure`, `pathFor`, `protected encodedPath`, `protected fileName`, `load`, `save` and `update`.
- `fileName(encodedProjectKey)` defaults to `<encoded>.json`; a host-scoped family overrides it.
- `DreamProjectStateStore`, `DreamProjectActivityStore`, `NightlyScheduleStore` and `SessionEndDreamStateStore` extend the base class, pass their segments and parser to `super`, and keep only their domain transitions (`updateActive`, `finish`, `settleStale`, `recordSettled`, `enqueue`, `restore`, …).
- `DreamProjectActivityStore` overrides `fileName` for the host-scoped file name and `load` for the family read across hosts; `DreamProjectStateStore` keeps `stateDir()` and `loadEncoded()` on top of `encodedPath`.
- `pathFor(projectKey)` stays public on the base class because callers and tests still resolve one store's file path.

## Rejected options

- **A standalone module per store (one file per sidecar kind)**: the shell is ten lines and the transitions are the part worth reading; a new file per store adds navigation cost without shrinking anything.
- **A free function `createSidecarStore(...)` returning a record of closures**: it hides the store behind an object literal, so the domain methods would still be written by hand and the class identity (`instanceof`, `pathFor` on a typed store) would be lost.
- **One generic store with a domain-method mixin**: the four stores' transitions differ in their guards (heartbeat TTL, host-scoped merge, debounce windows); sharing them would need options that encode each domain anyway.
- **Keep `updateSidecar`/`writeSidecar` in the store subclasses**: those calls take the path, the parser and the updater separately, which is exactly the triple the base class already holds; keeping them leaves two ways to persist the same file.

## Consequences

- Each store is its domain transitions plus a constructor; the parser, path and read/write plumbing live in one place.
- The base class adds `save` and `update` to every store's public surface; `DreamProjectActivityStore` overrides `update` to read the whole host family first, because the base `update` reads one path and would ignore another host's newer marker.
- A new project sidecar store only needs segments, a parser and its transitions.
- `test/unit/project-sidecar.test.ts` gains direct cases for the base class (path, load/save/update, `configure`, `fileName` override, damaged file); the existing store tests pass unchanged and no observable behaviour changes.
