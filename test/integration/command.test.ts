/**
 * `/dual-mem status` and `/dual-mem show` need to surface paths, usage, backups,
 * invalid lines and snapshot lag without breaking when a store is empty.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { execFileSync } from "node:child_process";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
} from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-command-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const fake = createFakePi({ "pi-dual-mem": { dataDir } });
  piDualMemExtension(fake.api);
  const ctx = createFakeContext({ cwd: root, sessionId: "command-session" });
  return { root, dataDir, fake, ctx };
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

describe("/dual-mem status", () => {
  it("prints both stores, usage, backup paths, invalid lines and snapshot lag", async () => {
    const { dataDir, fake, ctx } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "cmd-1",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    await upsert?.execute(
      "cmd-2",
      { scope: "project", category: "architecture", content: "uses vitest" },
      undefined,
      undefined,
      ctx,
    );
    await appendFile(join(dataDir, "global", "MEMORY.md"), "not a memory line\n", "utf8");
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);
    await upsert?.execute(
      "cmd-3",
      { scope: "global", category: "convention", content: "run tests before commit" },
      undefined,
      undefined,
      ctx,
    );

    const message = await runCommand(fake, ctx, "status");
    expect(message).toContain("pi-dual-mem status");
    expect(message).toContain("Global memory");
    expect(message).toContain("Project memory");
    expect(message).toContain(join(dataDir, "global", "MEMORY.md"));
    expect(message).toContain("backup:");
    expect(message).toContain("invalid lines: 1");
    expect(message).toContain("not a memory line");
    expect(message).toContain("1 behind disk");
  });
});

describe("/dual-mem show", () => {
  it("shows global entries only when asked for global", async () => {
    const { fake, ctx } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "show-1",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    await upsert?.execute(
      "show-2",
      { scope: "project", category: "architecture", content: "uses vitest" },
      undefined,
      undefined,
      ctx,
    );

    const message = await runCommand(fake, ctx, "show global");
    expect(message).toContain("Global memory");
    expect(message).toContain("- [preference] use pnpm");
    expect(message).not.toContain("Project memory");
  });

  it("prints usage for an unknown target", async () => {
    const { fake, ctx } = await setup();
    const message = await runCommand(fake, ctx, "show everything");
    expect(message).toContain("Usage: /dual-mem show [global|project]");
  });
});
describe("status bar", () => {
  it("shows both stores' usage percentages on session start", async () => {
    const { root, fake, ctx } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "status-1",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "status-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const status = [...sessionCtx.testUi.statuses.values()].find((value) =>
      value?.startsWith("mem "),
    );
    expect(status).toBeDefined();
    expect(status).toContain("G ");
    expect(status).toContain("P ");
  });
});

describe("legacy import script", () => {
  it("runs on a copied source, reports problems and skips duplicates on a second run", async () => {
    const { root } = await setup();
    const amasterDir = join(root, "legacy-amaster");
    const yandyDir = join(root, "legacy-yandy");
    const targetDir = join(root, "legacy-target");
    await mkdir(amasterDir, { recursive: true });
    await writeFile(
      join(amasterDir, "MEMORY.md"),
      `old global fact\n§\nsecond old fact\n§\n${"x".repeat(501)}`,
      "utf8",
    );
    await writeFile(join(amasterDir, "USER.md"), "user prefers tea\n", "utf8");
    const projectDir = join(yandyDir, "git", "github.com__owner__repo");
    await mkdir(projectDir, { recursive: true });
    await writeFile(join(projectDir, "MEMORY.md"), "- [Uses vitest](uses-vitest.md)\n", "utf8");
    await writeFile(
      join(projectDir, "uses-vitest.md"),
      "---\nname: Uses vitest\ndescription: Uses vitest in this repo\ntype: project\n---\n\nUses vitest in this repo\n",
      "utf8",
    );
    const scriptPath = fileURLToPath(new URL("../../scripts/import-legacy.mjs", import.meta.url));
    const runImport = (extra: string[] = []): string =>
      execFileSync(
        process.execPath,
        [scriptPath, "--amaster", amasterDir, "--yandy", yandyDir, "--to", targetDir, ...extra],
        { cwd: root, encoding: "utf8" },
      );

    const dryRun = runImport();
    expect(dryRun).toContain("Mode: DRY RUN");
    expect(dryRun).toContain("Unclassified entries: 3");
    expect(dryRun).toContain("Over limit entries: 1");
    expect(dryRun).toContain("Would import: 4");

    expect(runImport(["--write"])).toContain("Imported: 4");
    const globalFile = join(targetDir, "global", "MEMORY.md");
    const afterFirstRun = await readFile(globalFile, "utf8");
    expect(afterFirstRun).toContain("- [architecture] old global fact");
    expect(runImport(["--write"])).toContain("Duplicates skipped: 4");
    expect(await readFile(globalFile, "utf8")).toBe(afterFirstRun);
  });
});

describe("changes, undo and dates", () => {
  it("shows dates, lists changes and undoes the latest write", async () => {
    const { dataDir, fake, ctx } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "change-1",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    await appendFile(join(dataDir, "global", "MEMORY.md"), "- [gotcha] legacy line\n", "utf8");

    const show = await runCommand(fake, ctx, "show global");
    expect(show).toContain("created ");
    expect(show).toContain("updated ");
    expect(show).toContain("created unknown");

    const log = await runCommand(fake, ctx, "log 5");
    expect(log).toContain("upsert");
    expect(log).toContain("use pnpm");

    await runCommand(fake, ctx, "undo");
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).not.toContain(
      "- [preference] use pnpm",
    );
  });

  it("skips an already undone change when undoing again", async () => {
    const { dataDir, fake, ctx } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    for (const [id, content] of [
      ["undo-1", "first fact"],
      ["undo-2", "second fact"],
    ] as const) {
      await upsert?.execute(
        id,
        { scope: "global", category: "gotcha", content },
        undefined,
        undefined,
        ctx,
      );
    }

    await runCommand(fake, ctx, "undo");
    await runCommand(fake, ctx, "undo");
    const file = await readFile(join(dataDir, "global", "MEMORY.md"), "utf8");
    expect(file).not.toContain("first fact");
    expect(file).not.toContain("second fact");
    const log = await runCommand(fake, ctx, "log 10");
    expect(log.match(/undo of/g)).toHaveLength(2);
  });
});
