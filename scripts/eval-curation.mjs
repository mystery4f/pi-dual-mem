#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const usage = `Usage: node scripts/eval-curation.mjs [--fixture <holdout.jsonl>] [--replay <replay.json>] [--replay-only]

Runs the deterministic curation precision evaluation and replay evaluation.
Fixture paths resolve relative to the current working directory.`;

const args = process.argv.slice(2);
const options = new Map();
let replayOnly = false;
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--help" || arg === "-h") {
    console.log(usage);
    process.exit(0);
  }
  if (arg === "--replay-only") {
    replayOnly = true;
    continue;
  }
  if (arg === "--fixture" || arg === "--replay") {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) {
      console.error(`${arg} requires a path`);
      process.exit(2);
    }
    options.set(arg, resolve(process.cwd(), value));
    index += 1;
    continue;
  }
  console.error(`Unknown option: ${arg}\n\n${usage}`);
  process.exit(2);
}

const env = { ...process.env };
const fixture = options.get("--fixture");
const replay = options.get("--replay");
if (fixture === undefined) delete env.PI_DUAL_MEM_EVAL_FIXTURE;
else env.PI_DUAL_MEM_EVAL_FIXTURE = fixture;
if (replay === undefined) delete env.PI_DUAL_MEM_REPLAY_FIXTURE;
else env.PI_DUAL_MEM_REPLAY_FIXTURE = replay;

const targets = replayOnly
  ? ["test/integration/curation-replay.test.ts"]
  : ["test/unit/curation-eval.test.ts", "test/integration/curation-replay.test.ts"];
let exitCode = 0;
for (const target of targets) {
  const vitestBin = resolve(process.cwd(), "node_modules", "vitest", "vitest.mjs");
  const result = spawnSync(
    process.execPath,
    [vitestBin, "run", target, "--disable-console-intercept"],
    { env, stdio: "inherit" },
  );
  if (result.error !== undefined) {
    console.error(result.error.message);
    exitCode = 1;
    continue;
  }
  if (result.status !== 0) exitCode = result.status ?? 1;
}
process.exit(exitCode);
