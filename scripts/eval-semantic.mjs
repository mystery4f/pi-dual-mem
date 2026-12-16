#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const vitestBin = resolve(process.cwd(), "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(
  process.execPath,
  [vitestBin, "run", "test/unit/semantic-eval.test.ts", "--disable-console-intercept"],
  { env: process.env, stdio: "inherit" },
);
if (result.error !== undefined) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
