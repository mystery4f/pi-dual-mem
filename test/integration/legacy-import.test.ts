/**
 * The legacy import script now targets the v3 entry-file layout: every old
 * line or chunk becomes one `entries/<slug>.md`, the dry run changes nothing,
 * and a second run skips duplicates by type and body.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const script = join(process.cwd(), "scripts", "import-legacy.mjs");

let root: string;
let dataDir: string;
let agentDir: string;
let amasterDir: string;
let yandyDir: string;
let previousAgentDir: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-import-"));
  dataDir = join(root, "data");
  agentDir = join(root, "agent");
  amasterDir = join(root, "amaster");
  yandyDir = join(root, "yandy");
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "settings.json"),
    `${JSON.stringify({ "pi-dual-mem": { dataDir } }, null, 2)}\n`,
    "utf8",
  );
});

afterEach(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(root, { recursive: true, force: true });
});

async function writeWithParents(file: string, text: string): Promise<void> {
  await mkdir(join(file, ".."), { recursive: true });
  await writeFile(file, text, "utf8");
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

async function listEntries(dir: string): Promise<string[]> {
  return readdir(dir).catch(() => [] as string[]);
}

describe("legacy import script", () => {
  it("dry-runs, then writes entry files for both old formats", async () => {
    await writeWithParents(join(amasterDir, "MEMORY.md"), "use pnpm\n§\nprefer terse replies\n");
    await writeWithParents(join(yandyDir, "git", "repo1", "MEMORY.md"), "");
    await writeWithParents(
      join(yandyDir, "git", "repo1", "old-entry.md"),
      "---\ntype: project\ncreated: 2026-01-01T00:00:00.000Z\n---\n\nrepo uses vitest\n",
    );
    const args = ["--amaster", amasterDir, "--yandy", yandyDir];
    const dry = await run(process.execPath, [script, ...args]);
    expect(dry.stdout).toContain("Mode: DRY RUN");
    expect(await exists(join(dataDir, "global"))).toBe(false);

    const applied = await run(process.execPath, [script, ...args, "--write"]);
    expect(applied.stdout).toContain("Imported: 3");
    const globalFiles = await listEntries(join(dataDir, "global", "entries"));
    expect(globalFiles.sort()).toEqual(["prefer-terse-replies.md", "use-pnpm.md"]);
    const projectFiles = await listEntries(join(dataDir, "domains", "self", "repo1", "entries"));
    expect(projectFiles).toEqual(["repo-uses-vitest.md"]);
    const projectEntry = await readFile(
      join(dataDir, "domains", "self", "repo1", "entries", projectFiles[0] ?? ""),
      "utf8",
    );
    expect(projectEntry).toContain("name: repo uses vitest");
    expect(projectEntry).toContain("type: architecture");
    expect(projectEntry).toContain("repo uses vitest");

    const second = await run(process.execPath, [script, ...args, "--write"]);
    expect(second.stdout).toContain("Duplicates skipped: 3");
    expect(await listEntries(join(dataDir, "global", "entries"))).toHaveLength(2);
  });

  it("keeps the global store alone with --projects-only", async () => {
    await writeWithParents(join(amasterDir, "MEMORY.md"), "old global fact\n");
    await writeWithParents(join(yandyDir, "git", "repo1", "MEMORY.md"), "");
    await writeWithParents(
      join(yandyDir, "git", "repo1", "old-entry.md"),
      "---\ntype: project\n---\n\nproject fact\n",
    );
    const result = await run(process.execPath, [
      script,
      "--amaster",
      amasterDir,
      "--yandy",
      yandyDir,
      "--projects-only",
      "--write",
    ]);
    expect(result.stdout).toContain("skipped (--projects-only)");
    expect(await exists(join(dataDir, "global"))).toBe(false);
    const files = await listEntries(join(dataDir, "domains", "self", "repo1", "entries"));
    expect(files).toEqual(["project-fact.md"]);
  });
});
