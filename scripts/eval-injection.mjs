#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const usage = `Usage: node scripts/eval-injection.mjs --fixture <sample.json> --data-dir <dual-mem data dir>

Evaluates frozen full-index injection (A) against query-aware lexical top-5
excerpts (B) on a local real-prompt sample. The sample is never committed.
--data-dir defaults to ~/.pi/agent/dual-mem.`;

function expandHome(value) {
  if (value === "~") return homedir();
  if (value.startsWith("~/")) return join(homedir(), value.slice(2));
  return value;
}

const args = process.argv.slice(2);
const options = new Map();
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index];
  if (arg === "--help" || arg === "-h") {
    console.log(usage);
    process.exit(0);
  }
  if (arg === "--fixture" || arg === "--data-dir") {
    const value = args[index + 1];
    if (value === undefined || value.startsWith("--")) {
      console.error(`${arg} requires a path`);
      process.exit(2);
    }
    options.set(arg, resolve(process.cwd(), expandHome(value)));
    index += 1;
    continue;
  }
  console.error(`Unknown option: ${arg}\n\n${usage}`);
  process.exit(2);
}

const fixture = options.get("--fixture");
if (fixture === undefined) {
  console.error(`--fixture is required\n\n${usage}`);
  process.exit(2);
}
if (!existsSync(fixture)) {
  console.error(`Fixture not found: ${fixture}`);
  process.exit(2);
}
const dataDir = options.get("--data-dir") ?? resolve(homedir(), ".pi/agent/dual-mem");
const outputDir = mkdtempSync(join(tmpdir(), "pi-dual-mem-injection-"));
const outputPath = join(outputDir, "result.json");
const env = { ...process.env };
env.PI_DUAL_MEM_INJECTION_FIXTURE = fixture;
env.PI_DUAL_MEM_INJECTION_DATA_DIR = dataDir;
env.PI_DUAL_MEM_INJECTION_OUTPUT = outputPath;
const vitestBin = resolve(process.cwd(), "node_modules", "vitest", "vitest.mjs");
const result = spawnSync(
  process.execPath,
  [vitestBin, "run", "test/unit/injection-eval.test.ts", "--disable-console-intercept"],
  { env, stdio: "inherit" },
);
let exitCode = result.status ?? 1;
if (result.error !== undefined) {
  console.error(result.error.message);
  exitCode = 1;
}
if (exitCode === 0 && existsSync(outputPath)) {
  const data = JSON.parse(readFileSync(outputPath, "utf8"));
  const summary = {
    queries: data.queries,
    entries: data.entries,
    frozenChars: data.frozenChars,
    frozenTokenEstimate: Math.round(data.frozenTokenEstimate),
    avgExcerptChars: Math.round(data.avgExcerptChars),
    avgExcerptTokenEstimate: Math.round(data.avgExcerptTokenEstimate),
    charSavings: Number((data.charSavings * 100).toFixed(1)),
    recall: Number((data.recall * 100).toFixed(1)),
    precision: Number((data.precision * 100).toFixed(1)),
    zeroHitRatio: Number((data.zeroHitRatio * 100).toFixed(1)),
    falsePositiveQueries: data.falsePositiveQueries,
    noSharedRecall:
      data.noSharedRecall === null ? null : Number((data.noSharedRecall * 100).toFixed(1)),
    distinctInjectedBlocks: data.distinctInjectedBlocks,
    candidateLeak: data.candidateLeak,
    categories: data.categories,
    rows: data.rows.map((row) => ({
      id: row.id,
      category: row.category,
      expected: row.expected,
      top: row.top,
      hits: row.hits,
      chars: row.chars,
    })),
  };
  console.log(JSON.stringify(summary, null, 2));
}
rmSync(outputDir, { recursive: true, force: true });
process.exit(exitCode);
