/**
 * The promotion script is a one-shot tool run by the user, not the extension:
 * it must list candidates without touching anything, move exactly the approved
 * entry, and refuse a move that would duplicate a name in the target domain.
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
const script = join(process.cwd(), "scripts", "promote-domains.mjs");

let root: string;
let dataDir: string;
let previousAgentDir: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-promote-"));
  dataDir = join(root, "data");
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  const agentDir = join(root, "agent");
  process.env.PI_CODING_AGENT_DIR = agentDir;
  await mkdir(agentDir, { recursive: true });
  await writeFile(
    join(agentDir, "settings.json"),
    `${JSON.stringify(
      {
        "pi-dual-mem": {
          dataDir,
          domainDefinitions: { "pi-plugin": "Building pi extensions" },
        },
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
});

afterEach(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(root, { recursive: true, force: true });
});

async function seedSelfEntry(projectKey: string, slug: string, name: string, body: string) {
  const dir = join(dataDir, "domains", "self", projectKey, "entries");
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${slug}.md`),
    `---\nname: ${name}\ndescription: short\ntype: gotcha\ncreated: 2026-01-01T00:00:00.000Z\n---\n\n${body}\n`,
    "utf8",
  );
  return join(dir, `${slug}.md`);
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("promote-domains.mjs", () => {
  it("lists candidates and changes nothing without --approve", async () => {
    const source = await seedSelfEntry(
      "github.com__me__repo",
      "pi-plugin-hook",
      "pi plugin hook",
      "hooks run in a pi plugin",
    );
    await seedSelfEntry(
      "github.com__me__repo",
      "unrelated",
      "unrelated fact",
      "nothing about a subject",
    );
    const { stdout } = await run(process.execPath, [script]);
    expect(stdout).toContain('matched "pi plugin"');
    expect(stdout).toContain("pi plugin hook");
    expect(stdout).not.toContain("unrelated fact");
    expect(await exists(source)).toBe(true);
    expect(await exists(join(dataDir, "domains", "shared"))).toBe(false);
  });

  it("moves the approved candidate into the domain library", async () => {
    const source = await seedSelfEntry(
      "github.com__me__repo",
      "pi-plugin-hook",
      "pi plugin hook",
      "hooks run in a pi plugin",
    );
    const { stdout } = await run(process.execPath, [script, "--approve", "1"]);
    expect(stdout).toContain('Moved "pi plugin hook" to domain "pi-plugin"');
    expect(await exists(source)).toBe(false);
    const targetDir = join(dataDir, "domains", "shared", "pi-plugin", "entries");
    const files = await readdir(targetDir);
    expect(files).toEqual(["pi-plugin-hook.md"]);
    const text = await readFile(join(targetDir, files[0] ?? ""), "utf8");
    expect(text).toContain("name: pi plugin hook");
    expect(text).toContain("type: gotcha");
    expect(text).toContain("hooks run in a pi plugin");
    expect(text).toMatch(/^modified: \d{4}-\d{2}-\d{2}T/m);
  });

  it("refuses a move that would duplicate a name in the target domain", async () => {
    const source = await seedSelfEntry(
      "github.com__me__repo",
      "pi-plugin-hook",
      "pi plugin hook",
      "source body",
    );
    const targetDir = join(dataDir, "domains", "shared", "pi-plugin", "entries");
    await mkdir(targetDir, { recursive: true });
    await writeFile(
      join(targetDir, "existing.md"),
      "---\nname: pi plugin hook\ntype: gotcha\n---\n\ntarget body\n",
      "utf8",
    );
    const failure = await run(process.execPath, [script, "--approve", "1"]).catch((error) => error);
    expect(failure.code).toBe(1);
    expect(String(failure.stderr)).toContain("already holds an entry named");
    expect(await exists(source)).toBe(true);
    expect(await readFile(join(targetDir, "existing.md"), "utf8")).toContain("target body");
  });
});
