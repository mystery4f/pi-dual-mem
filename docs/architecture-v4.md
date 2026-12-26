# pi-dual-mem architecture plan (v4 convergence plan)

Status: 2026-12-26 proposal from the architect role; phases run after the owner's sign-off. Baseline: `main` @ `61f8a11`; every number was measured on that commit, the evidence is named next to it.

## Current state

- `src/`: 144 TypeScript files, 46,758 lines. The 2026-12-23 baseline `13fec1c` was 90 files, 38,852 lines; in three days files grew by 54 and lines by 7.9k.
- Directory import graph has 26 cycles (a script walked the static imports of every file under `src/**/*.ts`):
  - 21 cycles in the dream tool cluster: `dream-prompt.ts` ↔ `dream/tool-catalog.ts` ↔ `dream/toolbox.ts` ↔ `finishing.ts` / `investigation.ts` / `proposals.ts` / `validation.ts` / `tool-state.ts` / `dream-validation.ts` / `dream-run.ts`.
  - 3 cycles in `dream-runtime.ts` ↔ `dream-triggers.ts` ↔ `dream-dispatch.ts` ↔ `dream-session-end.ts`.
  - 1 cycle `dream-view.ts` ↔ `dream-view-projection.ts`; 1 cycle `config.ts` ↔ `domain-detectors.ts`.
- `src/config.ts` is imported by 45 modules, the highest fan-in in the repository. The field catalog `src/config-catalog.ts` holds 40 fields, the schema has 12 top-level groups, and the panel model `src/ui/config-panel-model.ts` is 1,020 lines.
- Hosts (`src/tools`, `src/commands`, `src/ui`) import storage modules directly along 48 edges: `entry-store`, `review-store`, `domain-stores`, `provenance`, `usage`, `changes`, `quarantine`, `capture-store`, `config-writer`.
- Eleven files exceed 800 lines: `pending-panel.ts` 1,667, `bundle-transaction.ts` 1,523, `review-store.ts` 1,505, `dream-run.ts` 1,322, `dream-view-transcript.ts` 1,206, `config.ts` 1,043, `memory-panel.ts` 1,030, `config-panel-model.ts` 1,019, `pending-queue.ts` 1,007, `capture-store.ts` 996, `index.ts` 981.
- Registered surface: 9 `dual_mem_*` tools, 21 `dream_*` tools, about 20 `/dual-mem` subcommands, 4 skills, 4 panels/widgets; the UI alone is 9,243 lines.
- One concept, the pending review, is spread over 9 modules: `pending.ts`, `pending-queue.ts`, `pending-review.ts`, `pending-bundles.ts`, `pending-reconcile.ts`, `review-store.ts`, `bundle-store.ts`, `bundle-transaction.ts`, `provisional-store.ts`. Three shapes of that record live on disk at the same time: v1 `provisional/<key>/active`, v2 `provisional/<key>/bundles`, v3 `ReviewItem` (`reviews/<key>/`); `pending-queue.ts` merges the three when reading. The legacy readers in `bundle-store.ts` and `provisional-store.ts` exist only for the one-time migration and for read-only surfaces before migration.
- About 25 persisted file families (`docs/persistence-architecture.md`) are written by roughly 20 different modules. The shared write helper and lock (ADR-0065) unified the low-level functions, not who writes which artifact.

## Root causes

- No service layer. Tools, commands, UI panels and dream tools each compose storage modules themselves and implement the same operations again and again. The one shared write path `src/entry-write.ts` covers entry upsert and delete only; reads, pending review, config and dream proposals have no shared entry. A fix in one place misses the other three, which users feel as "unreliable, a toy".
- Generations of the data model. The pending review exists in three generations that the read path merges; old modules and branches (`pending-bundles.ts`, the legacy branches of `pending-reconcile.ts`, the three-generation conversion in `pending-queue.ts`) still compile and still have tests. A field change must satisfy all three, so complexity multiplies.
- A constants file tangled with the prompt builder and the toolbox. `src/dream-prompt.ts` exports the contract constants `DREAM_TOOL_NAMES`, `DREAM_PROPOSAL_TOOL_NAMES`, `DREAM_MAX_REPORT_CHARS`, `DREAM_MAX_REASON_CHARS` and also imports the toolbox and the run input types, so all 21 cycles turn around it. Dream is the densest area of fix commits on 2026-12-25, and that is not a coincidence.
- Config as a global hub. 45 modules import the whole `config.ts`; changing one key means touching `config.ts`, `config-catalog.ts`, `config-panel-model.ts`, `pi-dual-mem.schema.json` and the docs. Tests pin the copies to each other, but structurally it is one fact copied four times.
- The gate does not check structure. `npm run verify` checks types, lint, English text, docs, command references and tests, but not cycles, layer order, host-to-store imports or file size. So the 2026-12-25 refactor batches (ADR-0065 to 0101) were each correct, yet together they took cycles from 0 to 26 and files from 90 to 144.

## Target module map

Dependencies point downward only: four layers plus a port layer, pinned by a script in `npm run verify`.

| Layer | Directory | Responsibility | May depend on |
| --- | --- | --- | --- |
| kernel | `src/kernel/` | Pure values and rules: category/scope constants, entry-name normalization, entry write rules, capacity, content safety, display text, error codes and `MemoryResult` | no local import |
| store | `src/store/` | One owner per persisted artifact: `file-lock.ts` (the only write/lock entry), `entry-file.ts`, `entry-store.ts`, `config-store.ts`, `review-store.ts`, `bundle-transaction.ts`, `capture-store.ts`, `sidecar.ts` (provenance/usage/changes/quarantine), `project-sidecar.ts`, `dream-state.ts`, `session-state.ts` | kernel |
| service | `src/service/` | Application layer: `memory-service.ts`, `pending-service.ts`, `dream-service.ts`, `config-service.ts`, `injection-service.ts`, `recall-service.ts` | kernel, store, port interfaces |
| host | `src/tools/`, `src/commands/`, `src/ui/`, `src/dream-tools/`, `src/index.ts` | Argument mapping, response text, panel rendering, wiring only | kernel, service |
| ports | `src/ports/` | External adapters: pi-durable conversation port, semantic-search command, domain detector loader; interfaces defined by services | kernel |

Hard rules: hosts never import stores (48 edges today, target 0); no layer imports upward; zero cycles in the repository.

## Target interfaces

- Every service method returns `MemoryResult<T>` (`MemoryFailureCode` plus failure detail); hosts only map it to text and no longer judge errors themselves.
- `MemoryService`: `list(query)`, `read(target)`, `search(query)`, `upsert(input)`, `delete(target)`, `move(input)`, `listLibraries()`. Tools, commands, recall and dream reads all go through it; none of them imports `entry-store`, `domain-stores`, `provenance` or `usage` anymore.
- `PendingService`: `list(scope)`, `confirm(id)`, `reject(id, feedback)`, `reconcile()`. The pending panel, `/dual-mem pending` and `dual_mem_list_pending` call only this; locking, baseline checks and transaction rollback hide behind it.
- `DreamContract` (new leaf module `src/dream/contract.ts`): tool name lists, parameter limits, `DREAM_MAX_*` constants and tool parameter schemas. `dream-prompt.ts` and `src/dream/tool-*.ts` depend downward on it only and no longer look at each other.
- `planDreamTrigger(state, event)`: pure function in `src/dream/trigger-planner.ts`; the runtime calls it and it does not import the runtime. The 3 cycles among `dream-runtime`, `dream-triggers`, `dream-dispatch` and `dream-session-end` disappear with it.
- Store contract: one store module owns one persisted artifact; methods take the config slice explicitly instead of importing the global `config.ts`; writes go through `atomicWrite` only and locks through `acquireOwnerLock` only (both in `src/store/file-lock.ts`).
- `ConfigService`: `catalog()` (the single field source of truth), `load(agentDir, projectDir)`, `update(patch)` (validation and write included).

## Target data model

- The entry format stays: `entries/<slug>.md`, frontmatter plus body, parsed exclusively by `entry-file.ts` (ADR-0016).
- One model for the pending review and proposals: `ReviewItem` v2 (ADR-0094). One-time migration converts the v1/v2 legacy files into ReviewItem, then deletes the old files and old read paths; `provisional-store.ts`, the legacy readers in `bundle-store.ts`, `pending-bundles.ts`, the legacy branches of `pending-reconcile.ts` and the three-generation merge in `pending-queue.ts` are removed together. The pending family drops from 9 modules to 4: `review-store.ts` (storage), `bundle-transaction.ts` (confirm/reject/rollback), `pending-queue.ts` (read-only view), `pending-service.ts` (lifecycle).
- Every persisted JSON carries a `schemaVersion`; migrations live in one registry, one version at a time, and the old read path is deleted in the same change. No record ever has two shapes read at the same time.
- Sidecar data (provenance, usage, changes, quarantine): append-only and best-effort, never blocking the main write (current semantics preserved), owned by one `sidecar.ts`; no second write path is introduced.
- Config: `config-catalog.ts` is the single field source of truth; `pi-dual-mem.schema.json`, parsed defaults, the panel model and tests are derived from it or pin it; consumers receive only their resolved config slice. `config.ts` shrinks to types plus parse/resolve.
- New `docs/data-model.md`: one table listing every persisted artifact, its owner module, schemaVersion and retention/cleanup policy; `persistence-architecture.md` stays as its detailed expansion.

## Guardrails enforced by verify

- `scripts/check-architecture.mjs` joins `npm run verify`, with a baseline in `.architecture-baseline.json`; counts may only go down:
  - cycles ≤ 0 (26 today);
  - host-to-store import edges = 0 (48 today);
  - layer-order violations = 0 (one-way layers);
  - files over 800 lines = 0 (today 11, whitelisted and frozen; no new ones);
  - write and lock calls appear only in `src/store/file-lock.ts` (scattered call sites are collected phase by phase).
- Red lines written into `AGENTS.md`:
  - a new persisted artifact, tool, command, config key or cross-layer module starts with an ADR; the ADR must name the old path it deletes, otherwise it is not approved;
  - one record never gets a second shape; a shape change is a one-time migration that deletes the old reader in the same change, with no "just in case" compatibility branch;
  - no new lock or write implementation, always `file-lock.ts`;
  - one artifact, one writing owner module.

## Evolution roadmap

Each phase ships and is accepted on its own; the next starts after the previous merges (acceptance-block rule).

| Phase | Work | Acceptance numbers |
| --- | --- | --- |
| P0 guardrail | Add `check-architecture.mjs` and the baseline; write the red lines into `AGENTS.md` | `npm run verify` green; baseline records 26 cycles / 48 host-to-store edges / 11 large files |
| P1 dream cycles | Add `dream/contract.ts` and `trigger-planner.ts`; flip import directions, no behavior change | cycles 26 to 2 (only `config` ↔ `domain-detectors` and `dream-view` ↔ `projection`); unit and integration tests unchanged and green |
| P2 data generations | One-time migration to ReviewItem, delete the v1/v2 read paths and modules; add migration tests | pending modules 9 to 4; cycles 2 to 0; zero cycles repository-wide |
| P3 service layer | Introduce `memory-service`, then `pending-service`, then `config-service`; tools, commands, UI and dream tools call services | host-to-store edges 48 to 0; one implementation per operation |
| P4 config single source | Derive schema/parse/panel from the catalog; split `config.ts` into types plus parse/resolve | `config.ts` fan-in 45 down to the service boundary; a key change touches only the catalog |
| P5 trim the surface | Classify keep / downgrade / drop by "is this the memory kernel"; order priority after the product manager's defect list lands | the architect publishes the criteria, the owner decides item by item |

Recommended today: P0 plus P1. No behavior changes, just the gate and the cycle break; lowest risk and it stops the drift immediately.

## Decisions needed from the owner

- The P2 one-time migration rewrites the old-format files (v1 provisional, v2 bundles) into ReviewItem and deletes the old files; that deletes user data and needs explicit approval.
- The P5 surface list: which tools, commands and panels are downgraded or removed; read it together with the product manager's defect list; the architect provides criteria first and does not cut anything yet.
- New ADR numbering starts at 0102; each of P0 to P4 opens with an ADR recording its interfaces and the paths it deletes.

## Standing decisions (not changed)

- Entries carry no backup copy; history comes from `changes.jsonl` plus `/dual-mem undo` (ADR-0009).
- The index is derived from entry files; no database or stored index (ADR-0016).
- Default write policies: `global: auto`, `domain: auto`, `profile: confirm` (ADR-0010).
- Dream proposals go through human review (ADR-0026, 0027, 0038, 0040).
- Injection drops shared-domain entries only and says so (ADR-0007, 0011); profile, global and self are never dropped.
- Recall off by default, zero confirmation by default (ADR-0046, 0054).
- One write path and owner-token lock (ADR-0065, 0080); ReviewStore is the single review store (ADR-0094); the config catalog is checked against the schema (ADR-0082).
