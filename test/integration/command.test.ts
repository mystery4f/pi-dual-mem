/**
 * `/dual-mem status` and `/dual-mem show` need to surface every library path,
 * its entry count, invalid entry files and snapshot lag without breaking when a
 * library is empty.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

async function upsertEntry(
  fake: ReturnType<typeof createFakePi>,
  ctx: ReturnType<typeof createFakeContext>,
  id: string,
  params: Record<string, unknown>,
): Promise<void> {
  const upsert = fake.tools.get("dual_mem_upsert");
  const result = await upsert?.execute(id, params, undefined, undefined, ctx);
  if (result?.isError === true) {
    throw new Error(`upsert failed: ${JSON.stringify(result.details)}`);
  }
}

describe("/dual-mem status", () => {
  it("prints every library, entry counts, invalid files and snapshot lag", async () => {
    const { dataDir, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "cmd-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });
    await upsertEntry(fake, ctx, "cmd-2", {
      category: "architecture",
      name: "vitest",
      content: "uses vitest",
    });
    await writeFile(join(dataDir, "global", "entries", "broken.md"), "not frontmatter\n", "utf8");
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);
    await upsertEntry(fake, ctx, "cmd-3", {
      scope: "global",
      category: "convention",
      name: "tests-first",
      content: "run tests before commit",
    });

    const message = await runCommand(fake, ctx, "status");
    expect(message).toContain("pi-dual-mem status");
    expect(message).toContain("Global memory");
    expect(message).toContain("This project (self domain)");
    expect(message).toContain(join(dataDir, "global", "entries"));
    expect(message).toContain("entries: 2");
    expect(message).toContain("invalid files: 1");
    expect(message).toContain("snapshot: global 1 (1 behind disk)");
  });
});

describe("/dual-mem show", () => {
  it("shows global entries only when asked for global", async () => {
    const { fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "show-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });
    await upsertEntry(fake, ctx, "show-2", {
      category: "architecture",
      name: "vitest",
      content: "uses vitest",
    });

    const message = await runCommand(fake, ctx, "show global");
    expect(message).toContain("Global memory");
    expect(message).toContain("- [preference] pnpm — use pnpm");
    expect(message).not.toContain("This project");
  });

  it("prints usage for an unknown target", async () => {
    const { fake, ctx } = await setup();
    const message = await runCommand(fake, ctx, "show everything");
    expect(message).toContain('Unknown library "everything"');
  });
});

describe("status bar", () => {
  it("shows each library's index usage as a percentage on session start", async () => {
    const { root, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "status-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "x".repeat(400),
    });
    const sessionCtx = createFakeContext({ cwd: root, sessionId: "status-session" });
    await fake.emit("session_start", { type: "session_start", reason: "startup" }, sessionCtx);
    const status = [...sessionCtx.testUi.statuses.values()].find((value) =>
      value?.startsWith("mem "),
    );
    expect(status).toBeDefined();
    expect(status).toMatch(/mem G [1-9]\d*% · S 0%/);
    expect(status).toContain("S 0");
  });
});

describe("legacy import script", () => {
  // The v2 importer still writes MEMORY.md files, which v3 no longer reads.
  // Slice 8 of scope-v3 rewrites it to emit entry files; this test returns then.
  it.skip("runs on a copied source, reports problems and skips duplicates on a second run", () => {
    expect(true).toBe(true);
  });
});

describe("changes, undo and dates", () => {
  it("shows dates, lists changes and undoes the latest write", async () => {
    const { dataDir, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "change-1", {
      scope: "global",
      category: "preference",
      name: "pnpm",
      content: "use pnpm",
    });

    const show = await runCommand(fake, ctx, "show global");
    expect(show).toContain("created ");
    expect(show).toContain("updated ");

    const log = await runCommand(fake, ctx, "log 5");
    expect(log).toContain("upsert");
    expect(log).toContain("pnpm");

    await runCommand(fake, ctx, "undo");
    const after = await runCommand(fake, ctx, "show global");
    expect(after).not.toContain("use pnpm");
    const files = (await readdir(join(dataDir, "global", "entries"))).filter((file) =>
      file.endsWith(".md"),
    );
    expect(files).toHaveLength(0);
  });

  it("skips an already undone change when undoing again", async () => {
    const { fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "undo-1", {
      scope: "global",
      category: "gotcha",
      name: "first",
      content: "first fact",
    });
    await upsertEntry(fake, ctx, "undo-2", {
      scope: "global",
      category: "gotcha",
      name: "second",
      content: "second fact",
    });

    await runCommand(fake, ctx, "undo");
    await runCommand(fake, ctx, "undo");
    const show = await runCommand(fake, ctx, "show global");
    expect(show).not.toContain("first fact");
    expect(show).not.toContain("second fact");
    const log = await runCommand(fake, ctx, "log 10");
    expect(log.match(/undo of/g)).toHaveLength(2);
  });
});

describe("/dual-mem domain new", () => {
  it("writes the same settings shape as the tool and keeps a backup", async () => {
    const { root, fake, ctx } = await setup();
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = root;
    try {
      await writeFile(join(root, "settings.json"), '{ "theme": "dark" }\n', "utf8");
      const message = await runCommand(fake, ctx, "domain new pi-plugin Building pi extensions");
      expect(message).toContain('Created domain "pi-plugin".');
      expect(message).toContain(`Settings: ${join(root, "settings.json")}`);
      const settings = JSON.parse(await readFile(join(root, "settings.json"), "utf8")) as Record<
        string,
        unknown
      >;
      expect(settings).toEqual({
        theme: "dark",
        "pi-dual-mem": { domainDefinitions: { "pi-plugin": "Building pi extensions" } },
      });
      expect(await readFile(join(root, "settings.json.bak"), "utf8")).toBe('{ "theme": "dark" }\n');
      const again = await runCommand(fake, ctx, "domain new pi-plugin Other");
      expect(again).toContain("already defined");
    } finally {
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous;
    }
  });
});

describe("/dual-mem audit", () => {
  it("lists suspicious entries without changing any file", async () => {
    const { dataDir, fake, ctx } = await setup();
    await upsertEntry(fake, ctx, "audit-1", {
      scope: "global",
      category: "gotcha",
      name: "doc pointer",
      content: "see docs/adr/0001 for the decision",
    });
    await upsertEntry(fake, ctx, "audit-2", {
      scope: "global",
      category: "gotcha",
      name: "huge fact",
      content: "y".repeat(2500),
    });
    await upsertEntry(fake, ctx, "audit-3", {
      scope: "global",
      category: "gotcha",
      name: "clean fact",
      content: "short and stable",
    });
    const entriesDir = join(dataDir, "global", "entries");
    const before = (await readdir(entriesDir)).sort();
    const message = await runCommand(fake, ctx, "audit");
    expect(message).toContain("pi-dual-mem audit (read-only");
    expect(message).toContain("doc pointer");
    expect(message).toContain("docs/adr or docs/scope path");
    expect(message).toContain("huge fact");
    expect(message).toContain("2500 characters");
    expect(message).not.toContain("clean fact");
    const after = (await readdir(entriesDir)).sort();
    expect(after).toEqual(before);
  });
});
