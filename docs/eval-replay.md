# Replay memory-effects evaluation (#38)

This harness compares the same fixed replay tasks with memory injected and with
memory disabled. It freezes a temporary copy of the selected memory stores, runs
each task twice in isolated directories, and writes a report without mutating
live entries.

## Run

From the repository root:

```bash
npm run eval:replay
```

Default options: task fixture `eval/replay/tasks.json`, project root `cwd`, data
directory `<agentDir>/dual-mem` (default `~/.pi/agent/dual-mem`), and a report at
`<dataDir>/dreams/replay-<YYYY-MM-DD>.md`. Pass model settings when needed:

```bash
npm run eval:replay -- --project-root /path/to/project --model provider/id --thinking low
```

Common options:

- `--tasks <file>` selects another task fixture.
- `--data-dir <dir>` selects the memory data directory.
- `--source-agent-dir <dir>` selects the Pi agent directory copied into each run (default `~/.pi/agent`).
- `--model <pattern>` and `--thinking <level>` forward model settings to Pi.
- `--runner <path>` uses a JSON fake runner instead of `pi` (tests and smoke checks; no model call).
- `--out <file.md>` writes a specific report path; paths inside memory stores are refused.
- `--timeout <ms>` sets each run's process timeout (default 180000).

## Snapshot freeze and reuse

A snapshot copies only `global/entries`, `domains`, and every host-scoped
`provenance-*.json` and `usage-*.json` file (skipping `.sync-conflict-*`) from the source data directory. Captures, provisional/dream output,
reports, and other state are not copied. Each run restores that snapshot into a
fresh temporary data directory, then applies the task's seeds with manual
provenance (`source: confirm`). Both modes use write policy `off`; the `off` run
does not load the extension at all.

```bash
# Print manifest only; useful for inspecting the frozen snapshot.
npm run eval:replay -- --snapshot-only --save-snapshot .tmp/replay-snapshot

# Reuse the same frozen snapshot for a later run.
npm run eval:replay -- --snapshot .tmp/replay-snapshot --out .tmp/replay-report.md
```

`--snapshot <dir>` and `--save-snapshot <dir>` are mutually exclusive.

## Task fixture format

`eval/replay/tasks.json` is a JSON object with `schemaVersion: 1` and a non-empty
`tasks` array. Each task has:

- `id`, optional `category`, `prompt`, `expectedEntries`, and `expect` with
  `containsAll`, `containsAny`, and `notContains` literal checks.
- `seed`: entries seeded only into the temporary replay data directory. A seed has
  `location` (`global`, `self`, or `shared:<domain>`), `name`, optional
  `description`, `type` (an entry category such as `preference` or `gotcha`), and
  `body`.

The committed fixture is synthetic and contains four tasks: a global preference,
a self convention, a global gotcha, and a no-memory control. Keep secrets and
private prompts out of committed fixtures and reports.

## Metrics and limits

For each task and mode, `pass` requires a non-empty answer that satisfies the
literal checks. Token totals come from the provider's JSON `usage` fields when
present; otherwise the report shows `n/a`. Retrieval hits count expected entry
names found in the injected `dual-mem-global` / `dual-mem-domains` system
sections in the session JSONL. The report is written to the selected `--out`
path (or under `dreams/`), outside the entry and sidecar stores.

The harness runs true Pi CLI calls only when explicitly executed without a fake
runner; tests use a fake runner and pure helpers, so they make no model or
network call. The four synthetic tasks are directional smoke evidence, not proof
of production accuracy. Reports can contain prompts and model answers; do not
commit private reports. See `test/unit/eval-replay.test.ts` for fixture,
isolation, helper, and report-path coverage.
