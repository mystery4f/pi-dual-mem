/**
 * Legacy-import smoke test fixtures and checks. The script must run without a
 * build, default to a dry run, import both old formats, report entries it
 * cannot classify or fit, and stay idempotent when run twice.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { encodeProjectKey } from "../../src/project-key.js";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(repoRoot, "scripts", "import-legacy.mjs");
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

async function writeFileWithParents(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, content, "utf8");
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch {
    return false;
  }
}

async function run(
  amasterDir: string,
  yandyDir: string,
  dataDir: string,
  extra: string[] = [],
): Promise<string> {
  return execFileSync(
    process.execPath,
    [scriptPath, "--amaster", amasterDir, "--yandy", yandyDir, "--to", dataDir, ...extra],
    { cwd: repoRoot, encoding: "utf8" },
  );
}

describe("legacy import script", () => {
  it("dry-runs, imports both formats, reports problems and is idempotent", async () => {
    const root = await tempRoot("pi-dual-mem-import-");
    const amasterDir = join(root, "amaster");
    const yandyDir = join(root, "yandy");
    const dataDir = join(root, "data");

    await writeFileWithParents(
      join(amasterDir, "MEMORY.md"),
      `old global fact\n§\nsecond old fact\n§\n${"x".repeat(501)}`,
    );
    await writeFileWithParents(join(amasterDir, "USER.md"), "user prefers tea\n");
    await writeFileWithParents(
      join(yandyDir, "git", "github.com__owner__repo", "MEMORY.md"),
      "- [Uses vitest](uses-vitest.md) — Uses vitest\n",
    );
    await writeFileWithParents(
      join(yandyDir, "git", "github.com__owner__repo", "uses-vitest.md"),
      "---\nname: Uses vitest\ndescription: Uses vitest in this repo\ntype: project\n---\n\nUses vitest in this repo\n",
    );
    await writeFileWithParents(
      join(yandyDir, "git", "github.com__owner__repo", "unknown.md"),
      "---\nname: Mystery\ndescription: Mystery type\ntype: mystery\n---\n\nbody\n",
    );

    const dryRun = await run(amasterDir, yandyDir, dataDir);
    expect(dryRun).toContain("Mode: DRY RUN");
    expect(dryRun).toContain("Unclassified");
    expect(dryRun).toContain("Over limit");
    expect(dryRun).toContain("Would import");
    expect(await exists(join(dataDir, "global", "MEMORY.md"))).toBe(false);

    const first = await run(amasterDir, yandyDir, dataDir, ["--write"]);
    expect(first).toContain("Imported");
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toContain(
      "- [architecture] old global fact",
    );
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toContain(
      "- [preference] user prefers tea",
    );
    const projectFile = join(dataDir, "projects", "github.com__owner__repo", "MEMORY.md");
    expect(await readFile(projectFile, "utf8")).toContain(
      "- [architecture] Uses vitest in this repo",
    );
    expect(await readFile(projectFile, "utf8")).not.toContain("Mystery type");
    expect(first).toContain("Over limit");
    expect(first).toContain("Unclassified");

    const before = await readFile(join(dataDir, "global", "MEMORY.md"), "utf8");
    const second = await run(amasterDir, yandyDir, dataDir, ["--write"]);
    expect(second).toContain("Duplicates");
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toBe(before);
  });

  it("stores legacy projects where the plugin looks, and can run for projects only", async () => {
    const root = await tempRoot("pi-dual-mem-import-local-");
    const amasterDir = join(root, "amaster");
    const yandyDir = join(root, "yandy");
    const dataDir = join(root, "data");
    const projects = [
      { legacyName: "home__kim__notes", key: "local/home/kim/notes" },
      { legacyName: "C_3a__Users__kim__notes", key: "local/C:/Users/kim/notes" },
    ];
    await writeFileWithParents(join(amasterDir, "MEMORY.md"), "old global fact\n");
    for (const { legacyName } of projects) {
      const projectDir = join(yandyDir, "local", legacyName);
      await writeFileWithParents(join(projectDir, "MEMORY.md"), "- [Border](border.md) — Border\n");
      await writeFileWithParents(
        join(projectDir, "border.md"),
        "---\nname: Border\ndescription: The border is blue\ntype: feedback\n---\n\nThe border is blue\n",
      );
    }

    const shown = await run(amasterDir, yandyDir, dataDir, [
      "--projects-only",
      "--show",
      "home__kim__notes",
    ]);
    expect(shown).toContain("The border is blue");
    expect(shown).not.toContain("C_3a__Users__kim__notes");

    const output = await run(amasterDir, yandyDir, dataDir, ["--projects-only", "--write"]);
    expect(output).toContain("Amaster: skipped (--projects-only)");
    expect(output).toContain(`projects/${encodeProjectKey("local/home/kim/notes")}`);
    expect(await exists(join(dataDir, "global", "MEMORY.md"))).toBe(false);
    for (const { key } of projects) {
      expect(
        await readFile(join(dataDir, "projects", encodeProjectKey(key), "MEMORY.md"), "utf8"),
      ).toContain("- [preference] The border is blue");
    }
  });
});
