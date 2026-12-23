/**
 * `/dual-mem search` through the extension command seam: active scope,
 * shared ranking parity, bounded output, usage/autocomplete and read-only
 * guarantees across config, migration, usage and debug paths.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { access, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

interface SeedEntry {
  name: string;
  type?: string;
  description: string;
  body: string;
  created?: string;
  modified?: string;
  slug?: string;
}

async function seedEntry(dataDir: string, domainDir: string, entry: SeedEntry): Promise<string> {
  const dir =
    domainDir === "global"
      ? join(dataDir, "global", "entries")
      : join(dataDir, "domains", domainDir, "entries");
  await mkdir(dir, { recursive: true });
  const slug =
    entry.slug ??
    (entry.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
      "entry");
  const file = join(dir, `${slug}.md`);
  const created = entry.created ?? "2026-01-01T00:00:00.000Z";
  const modified = entry.modified ?? created;
  await writeFile(
    file,
    `---\nname: ${entry.name}\ndescription: ${entry.description}\ntype: ${entry.type ?? "preference"}\ncreated: ${created}\nmodified: ${modified}\n---\n\n${entry.body}\n`,
    "utf8",
  );
  return file;
}

async function setup(
  config: Record<string, unknown> = {},
  options: { createDataDir?: boolean } = {},
) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-search-cmd-"));
  roots.push(root);
  const dataDir = join(root, "data");
  if (options.createDataDir !== false) await mkdir(dataDir, { recursive: true });
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    project: { key: "local" },
    domains: {
      definitions: { "pi-plugin": "Plugin work", dormant: "Inactive domain" },
      defaults: ["pi-plugin"],
    },
    ...config,
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, agentDir, fake };
}

interface RegisteredCommand {
  handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  getArgumentCompletions(prefix: string): Array<{ value: string; label?: string }> | null;
}

function commandOf(fake: ReturnType<typeof createFakePi>): RegisteredCommand {
  return fake.commands.get("dual-mem") as RegisteredCommand;
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  args: string,
  ctx: ReturnType<typeof createFakeContext>,
): Promise<{ message: string; type?: "info" | "warning" | "error" }> {
  await commandOf(fake).handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1) ?? { message: "" };
}

async function snapshotTree(root: string): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => null);
    if (entries === null) return;
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        files.set(`${path}/`, "dir");
        await walk(path);
      } else if (entry.isFile()) files.set(path, (await readFile(path)).toString("base64"));
    }
  };
  await walk(root);
  return files;
}

describe("/dual-mem search", () => {
  it("searches global, active shared domains and self with plain readable output", async () => {
    const { root, dataDir, fake } = await setup();
    await seedEntry(dataDir, "global", {
      name: "global hit",
      description: "global scope",
      body: "needle in global",
    });
    await seedEntry(dataDir, "shared/pi-plugin", {
      name: "active hit",
      type: "convention",
      description: "active shared",
      body: "needle in pi-plugin",
    });
    await seedEntry(dataDir, "self/local", {
      name: "self hit",
      description: "self scope",
      body: "needle in self",
    });
    await seedEntry(dataDir, "shared/dormant", {
      name: "inactive hit",
      description: "inactive shared",
      body: "needle in dormant",
    });
    await seedEntry(dataDir, "self/other", {
      name: "other hit",
      description: "other project",
      body: "needle in other",
    });
    const ctx = createFakeContext({ cwd: root, sessionId: "search-session" });

    const notification = await runCommand(fake, "search needle", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain(
      '3 matches for "needle" across profile, global, pi-plugin, self:',
    );
    expect(notification.message).toContain("- [global] (preference) global hit — global scope");
    expect(notification.message).toContain("- [pi-plugin] (convention) active hit — active shared");
    expect(notification.message).toContain("- [self] (preference) self hit — self scope");
    expect(notification.message).toContain("matched body");
    expect(notification.message).not.toContain("inactive hit");
    expect(notification.message).not.toContain("other hit");
    expect(notification.message.trim().startsWith("{")).toBe(false);
  });

  it("honors the session active-domain override", async () => {
    const { root, dataDir, fake } = await setup();
    await seedEntry(dataDir, "shared/pi-plugin", {
      name: "default hit",
      description: "default domain",
      body: "needle in default",
    });
    await seedEntry(dataDir, "shared/dormant", {
      name: "dormant hit",
      description: "selected domain",
      body: "needle in dormant",
    });
    const branch = [
      {
        type: "custom",
        customType: "pi-dual-mem:session-domains",
        data: {
          sessionId: "search-session",
          domains: ["dormant"],
          createdAt: "2026-01-01T00:00:00.000Z",
        },
      },
    ];
    const ctx = createFakeContext({ cwd: root, sessionId: "search-session", branch });

    const notification = await runCommand(fake, "search needle", ctx);

    expect(notification.message).toContain("across profile, global, dormant, self:");
    expect(notification.message).toContain("dormant hit");
    expect(notification.message).not.toContain("default hit");
  });

  it("prints usage for a missing query and lists search in autocomplete", async () => {
    const { root, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });

    const missing = await runCommand(fake, "search", ctx);
    expect(missing.type).toBe("info");
    expect(missing.message).toBe("Usage: /dual-mem search <query...>");

    const blankCtx = createFakeContext({ cwd: root });
    const blank = await runCommand(fake, "search    ", blankCtx);
    expect(blank.message).toBe("Usage: /dual-mem search <query...>");

    const completions = commandOf(fake).getArgumentCompletions("se") ?? [];
    expect(completions.map((item) => item.value)).toContain("search");
  });

  it("matches dual_mem_list_memories ranking, matched fields and snippets", async () => {
    const { root, dataDir, fake } = await setup();
    const paddedBody = `${"context ".repeat(30)}parity needle${" tail".repeat(30)}`;
    await seedEntry(dataDir, "global", {
      name: "parity name",
      description: "plain",
      body: "nothing else",
    });
    await seedEntry(dataDir, "global", {
      name: "parity second",
      description: "plain",
      body: "nothing else",
    });
    await seedEntry(dataDir, "shared/pi-plugin", {
      name: "description hit",
      description: "parity in description",
      body: "nothing",
    });
    await seedEntry(dataDir, "self/local", {
      name: "body hit",
      description: "plain",
      body: paddedBody,
    });
    const ctx = createFakeContext({ cwd: root });

    const notification = await runCommand(fake, "search parity", ctx);
    const hitLines = notification.message.split("\n").filter((line) => line.startsWith("- ["));
    const commandNames = hitLines.map((line) => {
      const match = /^- \[[^\]]+\] \([^)]+\) (.+?) — /.exec(line);
      return match?.[1];
    });

    const tool = fake.tools.get("dual_mem_list_memories");
    const listed = await tool?.execute(
      "list-parity",
      { query: "parity", sort: "relevance", limit: 50 },
      undefined,
      undefined,
      ctx,
    );
    const details = listed?.details as {
      libraries: Array<{
        location: string;
        entries: Array<{ name: string; match?: { fields: string[]; snippet?: string } }>;
      }>;
    };
    const listNames = details.libraries.flatMap((library) =>
      library.entries.map((entry) => entry.name),
    );

    expect(commandNames).toEqual(listNames);
    expect(commandNames[0]).toBe("parity name");
    const bodyHit = notification.message.split("\n").find((line) => line.includes("body hit"));
    expect(bodyHit).toBeDefined();
    const lines = notification.message.split("\n");
    const snippetLine = lines[lines.indexOf(bodyHit ?? "") + 1];
    expect(snippetLine).toBeDefined();
    expect(snippetLine).toContain("matched body:");
    const listBodyHit = details.libraries
      .flatMap((library) => library.entries)
      .find((entry) => entry.name === "body hit");
    expect(snippetLine).toContain(listBodyHit?.match?.snippet ?? "");
    expect(listBodyHit?.match?.fields.join(", ")).toContain("body");
  });

  it("limits output to the top results and says how many matched", async () => {
    const { root, dataDir, fake } = await setup();
    for (let index = 0; index < 7; index += 1) {
      await seedEntry(dataDir, "global", {
        slug: `count-${index}`,
        name: `count ${index}`,
        description: `match entry ${index}`,
        body: `match body ${index}`,
        created: `2026-01-0${index + 1}T00:00:00.000Z`,
      });
    }
    const ctx = createFakeContext({ cwd: root });

    const notification = await runCommand(fake, "search match", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain(
      'Showing top 5 of 7 matches for "match" across profile, global, pi-plugin, self:',
    );
    expect(notification.message.split("\n").filter((line) => line.startsWith("- ["))).toHaveLength(
      5,
    );
  });

  it("writes nothing and calls no provider when debug logging is enabled", async () => {
    const markerPath = join(tmpdir(), `pi-dual-mem-semantic-called-${Date.now()}-${Math.random()}`);
    roots.push(markerPath);
    const script = `require('node:fs').writeFileSync(${JSON.stringify(markerPath)}, 'called')`;
    const { root, dataDir, fake } = await setup({
      debug: { enabled: true },
      semantic: { provider: { command: process.execPath, args: ["-e", script] } },
    });
    await seedEntry(dataDir, "global", {
      name: "global hit",
      description: "readable",
      body: "needle readable",
    });
    await seedEntry(dataDir, "shared/pi-plugin", {
      name: "shared hit",
      description: "readable",
      body: "needle shared",
    });
    await mkdir(join(dataDir, "projects", "local"), { recursive: true });
    await writeFile(
      join(dataDir, "projects", "local", "MEMORY.md"),
      "- preference legacy note\n",
      "utf8",
    );
    const before = await snapshotTree(root);
    const ctx = createFakeContext({ cwd: root });

    const notification = await runCommand(fake, "search needle", ctx);

    expect(notification.type).toBe("info");
    expect(notification.message).toContain("global hit");
    expect(notification.message).toContain("shared hit");
    expect(await snapshotTree(root)).toEqual(before);
    expect((await readdir(dataDir)).sort()).toEqual(["domains", "global", "projects"]);
    expect(
      await access(markerPath).then(
        () => true,
        () => false,
      ),
    ).toBe(false);
    expect(await readdir(join(dataDir, "projects", "local"))).toEqual(["MEMORY.md"]);
  });

  it("fails closed with an actionable error when the data directory is missing", async () => {
    const { root, dataDir, fake } = await setup(
      { debug: { enabled: true } },
      { createDataDir: false },
    );
    const before = await snapshotTree(root);
    const ctx = createFakeContext({ cwd: root });

    const notification = await runCommand(fake, "search needle", ctx);

    expect(notification.type).toBe("error");
    expect(notification.message).toContain("Memory data directory was not found");
    expect(notification.message).toContain("dataDir");
    expect(notification.message).toContain("created nothing");
    expect(notification.message).toContain("Nothing was searched.");
    expect(await snapshotTree(root)).toEqual(before);
    expect(await readdir(dataDir).catch(() => null)).toBeNull();
  });
});
