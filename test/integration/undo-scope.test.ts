/**
 * `/dual-mem undo` must reverse the latest change made in the current
 * workspace. A project write recorded from another repository shares the same
 * change log, so it must neither be picked nor block this workspace's undo.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const execFileAsync = promisify(execFile);
const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-undo-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const repoA = join(root, "repo-a");
  const repoB = join(root, "repo-b");
  for (const repo of [repoA, repoB]) {
    await mkdir(repo, { recursive: true });
    await execFileAsync("git", ["init", "-q", repo], { windowsHide: true });
  }
  const fake = createFakePi({ "pi-dual-mem": { dataDir } });
  piDualMemExtension(fake.api);
  const ctxA = createFakeContext({ cwd: repoA, sessionId: "session-a" });
  const ctxB = createFakeContext({ cwd: repoB, sessionId: "session-b" });
  return { dataDir, fake, ctxA, ctxB };
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  args: string,
): Promise<string> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

async function projectFiles(dataDir: string): Promise<string[]> {
  const projectsDir = join(dataDir, "projects");
  const files: string[] = [];
  for (const entry of await readdir(projectsDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = join(projectsDir, entry.name, "MEMORY.md");
    files.push(await readFile(file, "utf8").catch(() => ""));
  }
  return files;
}

async function upsertProject(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  content: string,
): Promise<void> {
  const upsert = fake.tools.get("dual_mem_upsert");
  const result = await upsert?.execute(
    `call-${content}`,
    { scope: "project", category: "convention", content },
    undefined,
    undefined,
    ctx,
  );
  expect(result?.isError).not.toBe(true);
}

async function moveGlobalToProject(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  query: string,
): Promise<void> {
  const move = fake.tools.get("dual_mem_move");
  const result = await move?.execute(
    `move-${query}`,
    { from: "global", to: "project", query },
    undefined,
    undefined,
    ctx,
  );
  expect(result?.isError).not.toBe(true);
}

describe("undo across workspaces", () => {
  it("undoes this workspace's latest change, not another repository's", async () => {
    const { dataDir, fake, ctxA, ctxB } = await setup();

    await upsertProject(fake, ctxB, "this repo uses biome");
    await upsertProject(fake, ctxA, "that repo uses eslint");

    const message = await runCommand(fake, ctxB, "undo");
    expect(message).toContain("Undid upsert on project");

    const files = await projectFiles(dataDir);
    expect(files.some((text) => text.includes("that repo uses eslint"))).toBe(true);
    expect(files.join("\n")).not.toContain("this repo uses biome");
  });

  it("keeps a global change undoable while project records point elsewhere", async () => {
    const { fake, ctxA, ctxB } = await setup();

    await upsertProject(fake, ctxA, "foreign project fact");
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "call-global",
      { scope: "global", category: "preference", content: "prefer tables over prose" },
      undefined,
      undefined,
      ctxB,
    );

    const message = await runCommand(fake, ctxB, "undo");
    expect(message).toContain("Undid upsert on global");
  });

  it("ignores a move that brought a global entry into another repository", async () => {
    const { dataDir, fake, ctxA, ctxB } = await setup();

    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "call-global",
      { scope: "global", category: "preference", content: "shared global fact" },
      undefined,
      undefined,
      ctxA,
    );
    await moveGlobalToProject(fake, ctxA, "shared global fact");

    const message = await runCommand(fake, ctxB, "undo");
    expect(message).toContain("No change is available to undo in this workspace");

    const files = await projectFiles(dataDir);
    expect(files.join("\n")).toContain("shared global fact");
  });

  it("undoes a move this workspace made", async () => {
    const { dataDir, fake, ctxA } = await setup();

    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "call-global",
      { scope: "global", category: "preference", content: "moves back" },
      undefined,
      undefined,
      ctxA,
    );
    await moveGlobalToProject(fake, ctxA, "moves back");

    const message = await runCommand(fake, ctxA, "undo");
    expect(message).toContain("Undid move on global");

    const globalText = await readFile(join(dataDir, "global", "MEMORY.md"), "utf8");
    expect(globalText).toContain("moves back");
  });
});
