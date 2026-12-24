# ADR-0085 — Capture observation module

## Background

`src/capture-store.ts` mixed two concerns: parsing a pi user prompt, assistant
message or tool call into one T0 capture observation and resolving the active
project bucket, together with disk persistence, reads, clearing and the project
dream lock. The pi event handlers in `src/index.ts` repeated the parsing
branches inline: slash and empty prompt filtering, assistant and thinking
switch checks, the bounded in-flight tool-start map, path and failure switch
checks, warning state and the append call through `resolveCaptureProject` and
`CaptureStore.append`.

No module owned the question "what is a capture observation". Pure parsing and
project resolution needed a filesystem only because they lived beside the
store, and the event branching could only be tested through the full extension
factory with real files.

## Decision

- Add `src/capture-observation.ts` that owns one capture observation:
  - the observation types `CaptureTool`, `CaptureProject`, `CaptureAppendInput`
    and `CaptureAppendResult`;
  - project resolution (`resolveCaptureProject`, `clearCaptureProjectCache`)
    with its git identity cache;
  - pure tool-arg and tool-result parsing (`captureToolPath`,
    `captureToolTarget`, `captureToolError`, `captureOneLine`,
    `sanitizeCaptureToolField`) and the tool limits
    `CAPTURE_TOOL_TARGET_LIMIT` and `CAPTURE_TOOL_ERROR_LIMIT`;
  - pure observation builders (`captureUserObservation`,
    `captureAssistantObservation`, `captureToolObservation`) that implement the
    slash prompt, assistant/thinking switch, path/failure switch and
    `dual_mem_*` exclusion rules;
  - `CaptureToolStartTracker`, the bounded map of in-flight tool starts that
    keeps only the tool name and sanitized path;
  - `CaptureObserver`, the persistence entry point that takes a small
    `CaptureObservationSink` (`append(project, sessionId, input)`), the
    resolver, an optional debug log callback and a minimal observer context
    (`cwd`, `sessionId`, `notify`). It owns the one-warning-per-session state,
    lazy config lookup on tool end, and resetting both the warning and the tool
    tracker between sessions or tree branches.
- `src/capture-store.ts` keeps the disk store: record validation, append
  persistence, reads, scan windows, history, strict inspect, clear, archive and
  the project dream lock. It imports the observation types and parsing helpers
  from `capture-observation.ts`. It re-exports the moved symbols so existing
  import sites and the historical parser tests keep their existing names.
- The `before_agent_start`, `message_end`, `tool_execution_start`,
  `tool_execution_end`, `session_start` and `session_tree` handlers in
  `src/index.ts` become thin calls: they build the observer context, pass the
  config getter and events, and no longer parse tool arguments, join assistant
  blocks or keep the in-flight tool map inline.
- Stored record files, JSON shape, dedupe behavior, warning texts and levels,
  debug log events and error messages stay identical. The pure functions and
  `CaptureObserver` are unit-tested without touching disk by using an in-memory
  sink and resolver in `test/unit/capture-observation.test.ts`.

## Rejected alternatives

- **Leave parsing in `capture-store.ts` and only extract event wiring**:
  parsing would stay coupled to the store's disk module, and unit tests would
  still import the 1,100-line store to test pure functions.
- **Extract only pure functions and leave `CaptureObserver` logic inline in
  `src/index.ts`**: the one-warning-per-session state, the bounded tool-start
  map and the append debug and exception flow would remain untestable without
  the full extension factory.
- **Move the store reads, clear and dream lock into the new module**: those
  operations already have narrow methods on `CaptureStore` and consumers such
  as the command, doctor and dream modules depend on them; moving them would
  widen this change beyond observation without reducing coupling.
- **Pass the pi extension context and `CaptureStore` directly into the
  observer**: the observer would depend on host event types and the concrete
  disk store, which keeps unit tests on the filesystem. A minimal context and
  `CaptureObservationSink` preserve the same runtime sequence.

## Consequences

- `src/capture-observation.ts` is the single owner of capture observation
  parsing, project resolution, observation branching and the observer append
  entry point; `src/capture-store.ts` owns persistence and remains unchanged in
  behavior and public surface.
- New event parsing rules or switches belong in the pure builders; per-session
  warning and tool-start state belong in `CaptureObserver`.
- `test/unit/capture-observation.test.ts` covers pure parsing, switch rules,
  bounded tool tracking, warning deduplication, exception logging and project
  option forwarding without disk. Existing capture store and integration tests
  continue to cover disk records, event wiring and file formats.
- `npm run verify` covers typecheck, lint, the English check, docs checks and
  the full unit and integration suites.
