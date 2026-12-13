/**
 * English gate: the checker script must fail on CJK text and on a line holding only
 * full-width punctuation, pass a clean tree, and pass over the shipped source, skills
 * and scripts.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));
const scriptPath = join(repoRoot, "scripts", "check-english.mjs");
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

function run(rootsToCheck: string[]): ReturnType<typeof spawnSync> {
  return spawnSync(process.execPath, [scriptPath, ...rootsToCheck], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

describe("english gate", () => {
  it("reports a file holding CJK text and one holding only full-width punctuation", async () => {
    const root = await tempRoot("pi-dual-mem-english-");
    await mkdir(join(root, "nested"));
    await writeFile(join(root, "clean.ts"), "export const greeting = 'hello';\n", "utf8");
    await writeFile(join(root, "nested", "cjk.ts"), "export const label = '已读取';\n", "utf8");
    await writeFile(
      join(root, "nested", "punctuation.ts"),
      "export const note = 'ok（done）：yes';\n",
      "utf8",
    );

    const result = run([root]);

    expect(result.status).toBe(1);
    expect(result.stdout).toContain(`${join("nested", "cjk.ts")}:1`);
    expect(result.stdout).toContain(`${join("nested", "punctuation.ts")}:1`);
    expect(result.stdout).not.toContain("clean.ts");
  });

  it("passes a tree without CJK text or full-width punctuation", async () => {
    const root = await tempRoot("pi-dual-mem-english-clean-");
    await writeFile(join(root, "clean.ts"), "export const greeting = 'hello';\n", "utf8");

    const result = run([root]);

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
  });

  it("passes over the shipped source, skills and scripts", () => {
    const result = run(["src", "skills", "scripts"]);

    expect(result.status).toBe(0);
    expect(result.stdout).not.toMatch(/:\d+: /);
  });
});
