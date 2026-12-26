/**
 * Replay evaluation harness (#38): task fixture validation, isolated snapshot
 * copying, runner plumbing, report generation and pure helper behavior.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildPiArgs,
  encodeProjectKey,
  evaluateChecks,
  normalizeRemoteUrl,
  normalizeUsage,
  parsePiOutput,
  type ReplayTask,
  scanInjectedMemory,
  validateTasksDocument,
} from "../../scripts/eval-replay.mjs";
import { hostScopedPath } from "../../src/host-file.js";

const roots: string[] = [];
const SCRIPT = resolve(process.cwd(), "scripts/eval-replay.mjs");
const FIXTURE = resolve(process.cwd(), "eval/replay/tasks.json");

afterEach(async () => {
  await Promise.all(
    roots
      .splice(0)
      .map((root) => rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })),
  );
});

async function tempRoot(): Promise<string> {
  // Windows mkdtemp can hand back an 8.3 short path (ADMINI~1); the replay
  // script realpaths its inputs, so key the fixture off the same real path.
  const root = await realpath(await mkdtemp(join(tmpdir(), "pi-dual-mem-eval-replay-")));
  roots.push(root);
  return root;
}

async function write(path: string, content: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  await writeFile(path, content, "utf8");
}

async function readFixture(): Promise<ReplayTask[]> {
  return validateTasksDocument(JSON.parse(await readFile(FIXTURE, "utf8")), FIXTURE);
}

async function listFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await visit(full);
      else found.push(full);
    }
  }
  try {
    await visit(root);
  } catch {
    return [];
  }
  return found;
}

async function writeFakeRunner(root: string): Promise<string> {
  const path = join(root, "fake-runner.mjs");
  await writeFile(
    path,
    [
      'import { readdirSync, readFileSync } from "node:fs";',
      'import { basename, join } from "node:path";',
      "",
      'const request = JSON.parse(readFileSync(process.argv[2], "utf8"));',
      "function walk(dir) {",
      "  const out = [];",
      "  for (const entry of readdirSync(dir, { withFileTypes: true })) {",
      "    const full = join(dir, entry.name);",
      "    if (entry.isDirectory()) out.push(...walk(full));",
      "    else out.push(full);",
      "  }",
      "  return out;",
      "}",
      "const files = walk(request.dataDir);",
      "const seedFound = request.task.expectedEntries.every((name) =>",
      '  files.some((file) => file.endsWith(".md") && readFileSync(file, "utf8").includes("name: " + name)),',
      ");",
      'const config = JSON.parse(readFileSync(join(request.agentDir, "pi-dual-mem.json"), "utf8"));',
      'const configOff = Object.values(config.writePolicy).every((value) => value === "off");',
      'const provenance = JSON.parse(readFileSync(files.find((file) => /^provenance(-[a-z0-9-]+)?\\.json$/.test(basename(file))), "utf8"));',
      "const seeded = Object.values(provenance.entries ?? {}).some(",
      '  (entry) => entry.source === "confirm" && entry.level === "manual" && entry.createdAt,',
      ");",
      'let text = "I do not know";',
      'if (request.task.expectedEntries.length === 0) text = request.task.expect.containsAll[0] ?? "unknown";',
      'else if (request.mode === "on" && seedFound && configOff && seeded) text = request.task.expect.containsAll[0] ?? "unknown";',
      "process.stdout.write(JSON.stringify({",
      "  text,",
      "  usage: { input: 10, output: 5, totalTokens: 15 },",
      '  stopReason: "stop",',
      "  errorMessage: null,",
      "}));",
    ].join("\n"),
    "utf8",
  );
  return path;
}

describe("replay task fixture", () => {
  it("accepts the committed synthetic fixture", async () => {
    const tasks = await readFixture();
    expect(tasks).toHaveLength(4);
    expect(tasks[0]?.expectedEntries).toEqual(["replay-package-manager"]);
    expect(tasks.some((task) => task.category === "control")).toBe(true);
  });

  it("rejects invalid task documents", () => {
    expect(() => validateTasksDocument({ schemaVersion: 1, tasks: [] }, "fixture")).toThrow(
      "at least one task",
    );
    expect(() =>
      validateTasksDocument(
        {
          schemaVersion: 1,
          tasks: [
            { id: "same", prompt: "one", expectedEntries: [], expect: {}, seed: [] },
            { id: "same", prompt: "two", expectedEntries: [], expect: {}, seed: [] },
          ],
        },
        "fixture",
      ),
    ).toThrow("Duplicate task id: same");
  });
});

describe("replay pure helpers", () => {
  it("normalizes remotes and project keys", () => {
    expect(normalizeRemoteUrl("git@github.com:mystery4f/pi-dual-mem.git")).toBe(
      "github.com/mystery4f/pi-dual-mem",
    );
    expect(normalizeRemoteUrl("https://github.com/mystery4f/pi-dual-mem")).toBe(
      "github.com/mystery4f/pi-dual-mem",
    );
    expect(normalizeRemoteUrl("file:///tmp/owned")).toBeUndefined();
    expect(encodeProjectKey("github.com/mystery4f/pi-dual-mem")).toBe(
      "github.com__mystery4f__pi-dual-mem",
    );
  });

  it("normalizes provider usage and parses pi JSON events", () => {
    expect(normalizeUsage({ input: 11, output: 7, totalTokens: 18 })).toEqual({
      inputTokens: 11,
      outputTokens: 7,
      cacheReadTokens: null,
      cacheWriteTokens: null,
      totalTokens: 18,
    });
    const parsed = parsePiOutput(
      [
        JSON.stringify({ type: "message_update", usage: { input: 2, output: 3, total: 5 } }),
        JSON.stringify({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "pnpm is preferred" }],
            stopReason: "stop",
          },
        }),
      ].join("\n"),
    );
    expect(parsed.text).toBe("pnpm is preferred");
    expect(parsed.usage?.inputTokens).toBe(2);
    expect(parsed.usage?.totalTokens).toBe(5);
    expect(parsed.errorMessage).toBeNull();
  });

  it("builds isolated pi arguments for on and off runs", async () => {
    const task = (await readFixture())[0] as ReplayTask;
    const fixtureRoot = join(tmpdir(), "pi-dual-mem-replay-fixture");
    const base = {
      task,
      model: "provider/model",
      thinking: "low",
      agentDir: join(fixtureRoot, "agent"),
      sessionDir: join(fixtureRoot, "sessions"),
      repoRoot: join(fixtureRoot, "repo"),
    };
    const onArgs = buildPiArgs({ ...base, mode: "on" });
    const offArgs = buildPiArgs({ ...base, mode: "off" });
    expect(onArgs).toContain("--extension");
    expect(onArgs).toContain(join(base.repoRoot, "src", "index.ts"));
    expect(onArgs).toContain("--no-extensions");
    expect(onArgs).toContain("--mode");
    expect(onArgs).toContain("json");
    expect(onArgs).toContain("--no-tools");
    expect(onArgs).toContain("--no-context-files");
    expect(offArgs).not.toContain("--extension");
    expect(offArgs).toContain("--");
    expect(offArgs.at(-1)).toBe(task.prompt);
  });

  it("evaluates checks and scans injected system sections", async () => {
    const task = (await readFixture())[0] as ReplayTask;
    expect(evaluateChecks(task, "Use pnpm for this repo").pass).toBe(true);
    expect(evaluateChecks(task, "Use npm for this repo").missingAll).toEqual(["pnpm"]);
    const root = await tempRoot();
    const sessionDir = join(root, "sessions");
    await write(
      join(sessionDir, "session.jsonl"),
      [
        JSON.stringify({
          type: "system",
          sections: {
            "dual-mem-global": "preference:\n- replay-package-manager — pnpm",
            "dual-mem-domains": "self:\n- replay-deploy-channel — staging",
          },
        }),
        JSON.stringify({ type: "message_end", message: { role: "assistant", content: "ok" } }),
      ].join("\n"),
    );
    const injected = await scanInjectedMemory(sessionDir);
    expect(injected.text).toContain("replay-package-manager");
    expect(injected.text).toContain("replay-deploy-channel");
    expect(injected.chars).toBeGreaterThan(0);
    expect(injected.sessionFiles).toBe(1);
  });
});

describe("replay CLI isolation and reporting", () => {
  it("creates a frozen snapshot without copying capture or dream data", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    const snapshotDir = join(root, "snapshot");
    await write(
      join(dataDir, "global", "entries", "keep.md"),
      "---\nname: keep\n type: preference\n---\n\nKeep this.\n",
    );
    await write(hostScopedPath(dataDir, "provenance", ".json"), '{"version":1,"entries":{}}\n');
    await write(hostScopedPath(dataDir, "usage", ".json"), '{"version":1,"entries":{}}\n');
    await write(join(dataDir, "captures", "secret.jsonl"), '{"prompt":"private"}\n');
    await write(join(dataDir, "dreams", "old.md"), "old dream\n");
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--tasks",
        FIXTURE,
        "--data-dir",
        dataDir,
        "--project-root",
        join(root, "project"),
        "--save-snapshot",
        snapshotDir,
        "--snapshot-only",
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(0);
    const manifest = JSON.parse(result.stdout) as {
      hash: string;
      files: number;
      schemaVersion: number;
    };
    expect(manifest.schemaVersion).toBe(1);
    expect(manifest.hash).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.files).toBeGreaterThan(0);
    const copied = await listFiles(join(snapshotDir, "data"));
    expect(copied.some((file) => file.endsWith("keep.md"))).toBe(true);
    expect(copied.some((file) => file.includes("captures") || file.includes("dreams"))).toBe(false);
    expect(await listFiles(dataDir)).toEqual(
      expect.arrayContaining([join(dataDir, "captures", "secret.jsonl")]),
    );
    expect(await readFile(join(dataDir, "global", "entries", "keep.md"), "utf8")).toContain(
      "Keep this.",
    );
  });

  it("runs all tasks against a fake runner and writes a report outside memory stores", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "project"), { recursive: true });
    const dataDir = join(root, "data");
    const runner = await writeFakeRunner(root);
    await write(
      join(dataDir, "global", "entries", "live.md"),
      "---\nname: live\n type: preference\n---\n\nLive entry.\n",
    );
    await write(hostScopedPath(dataDir, "provenance", ".json"), '{"version":1,"entries":{}}\n');
    const reportPath = join(root, "report.md");
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--tasks",
        FIXTURE,
        "--data-dir",
        dataDir,
        "--project-root",
        join(root, "project"),
        "--runner",
        runner,
        "--out",
        reportPath,
      ],
      { encoding: "utf8" },
    );
    const diagnosticReport = await readFile(reportPath, "utf8").catch(() => "(no report)");
    expect(
      result.status,
      `${String(result.stderr)}${String(result.stdout)}${diagnosticReport}`,
    ).toBe(0);
    expect(result.stdout).toContain("memory on passed: 4/4");
    expect(result.stdout).toContain("memory off passed: 1/4");
    const report = await readFile(reportPath, "utf8");
    expect(report).toContain("# Replay memory-effects report");
    expect(report).toContain("live memory stores mutated: no");
    expect(report).toContain("global-preference");
    expect(report).toContain("no-memory-control");
    const live = await readFile(join(dataDir, "global", "entries", "live.md"), "utf8");
    expect(live).toContain("Live entry.");
    expect((await listFiles(dataDir)).length).toBe(2);
  });

  it("refuses a report path inside memory stores", async () => {
    const root = await tempRoot();
    const dataDir = join(root, "data");
    await mkdir(dataDir, { recursive: true });
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--tasks",
        FIXTURE,
        "--data-dir",
        dataDir,
        "--project-root",
        join(root, "project"),
        "--runner",
        await writeFakeRunner(root),
        "--out",
        join(dataDir, "global", "report.md"),
      ],
      { encoding: "utf8" },
    );
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("outside memory stores");
    await expect(stat(join(dataDir, "global", "report.md"))).rejects.toBeTruthy();
  });
});
