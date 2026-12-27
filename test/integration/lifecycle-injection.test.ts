/**
 * T3-1 lifecycle injection acceptance: expired, superseded and stale entries
 * are withheld from the injected index and reported in the injection warning,
 * while store.read, listing, search and read still find them.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { ProvenanceStore } from "../../src/provenance.js";
import { UsageStore } from "../../src/usage.js";
import { seedUserConfig } from "../support/config.js";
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

const today = (): string => new Date().toISOString().slice(0, 10);
const yesterday = (): string =>
  new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString().slice(0, 10);

interface SeedEntry {
  slug: string;
  name: string;
  body: string;
  extra?: readonly string[];
  created?: string;
  modified?: string;
}

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-lifecycle-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    project: { key: "local" },
  });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, fake };
}

async function writeEntry(dataDir: string, entry: SeedEntry): Promise<void> {
  const dir = join(dataDir, "global", "entries");
  await mkdir(dir, { recursive: true });
  const created = entry.created ?? new Date().toISOString();
  const modified = entry.modified ?? created;
  const lines = [
    "---",
    `name: ${entry.name}`,
    `description: ${entry.name} description`,
    ...(entry.extra ?? []),
    "type: gotcha",
    `created: ${created}`,
    `modified: ${modified}`,
    "---",
    "",
    entry.body,
    "",
  ];
  await writeFile(join(dir, `${entry.slug}.md`), lines.join("\n"), "utf8");
  await new ProvenanceStore(dataDir).record({ dir, name: entry.name }, "manual", "upsert");
}

interface ToolResult {
  content?: Array<{ text?: string }>;
  details?: {
    libraries?: Array<{
      entries?: Array<{ name: string }>;
    }>;
    found?: { entry?: { name: string } };
  };
  isError?: boolean;
}

interface RegisteredCommand {
  handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
}

async function runCommand(
  fake: ReturnType<typeof createFakePi>,
  args: string,
  ctx: ReturnType<typeof createFakeContext>,
): Promise<string> {
  const command = fake.commands.get("dual-mem") as RegisteredCommand;
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

describe("lifecycle retirement at the injection seam", () => {
  it("withholds expired, superseded and stale entries but keeps them searchable", async () => {
    const { root, dataDir, fake } = await setup();
    await writeEntry(dataDir, {
      slug: "expired",
      name: "expired fact",
      body: "expired body",
      extra: [`validUntil: ${yesterday()}`],
    });
    await writeEntry(dataDir, {
      slug: "old-superseded",
      name: "old fact",
      body: "old body",
    });
    await writeEntry(dataDir, {
      slug: "new-superseder",
      name: "new fact",
      body: "new body",
      extra: ["supersedes: old fact"],
    });
    await writeEntry(dataDir, {
      slug: "stale-unused",
      name: "stale fact",
      body: "stale body",
      created: "2020-01-01T00:00:00.000Z",
    });
    await writeEntry(dataDir, {
      slug: "recently-used",
      name: "recently used fact",
      body: "recently used body",
      created: "2020-01-01T00:00:00.000Z",
    });
    await writeEntry(dataDir, {
      slug: "active",
      name: "active fact",
      body: "active body",
      extra: [`validUntil: ${today()}`],
    });
    const globalDir = join(dataDir, "global", "entries");
    await new UsageStore(dataDir).recordRead(globalDir, "recently used fact");

    const ctx = createFakeContext({ cwd: root, sessionId: "session-lifecycle" });
    const event = createBeforeAgentStartEvent();
    await fake.emit("before_agent_start", event, ctx);

    const globalSection = event.systemPromptOptions.sections["dual-mem-global"] ?? "";
    expect(globalSection).not.toContain("expired fact");
    expect(globalSection).not.toContain("old fact");
    expect(globalSection).not.toContain("stale fact");
    expect(globalSection).toContain("new fact");
    expect(globalSection).toContain("recently used fact");
    expect(globalSection).toContain("active fact");

    const domainsSection = event.systemPromptOptions.sections["dual-mem-domains"] ?? "";
    expect(domainsSection).toContain("3 entries retired from injection");
    expect(domainsSection).not.toContain("memory store unavailable");
    const snapshot = fake.entries.find((entry) => entry.customType === "pi-dual-mem:snapshot");
    const data = snapshot?.data as { budget?: { unreadable?: string[] } };
    expect(data.budget?.unreadable).toContain("3 entries retired from injection");

    const list = fake.tools.get("dual_mem_list_memories");
    const listed = (await list?.execute(
      "list-1",
      { scope: "global", limit: 50 },
      undefined,
      undefined,
      ctx,
    )) as ToolResult | undefined;
    expect(listed?.isError).not.toBe(true);
    const listedNames =
      listed?.details?.libraries?.flatMap((library) =>
        (library.entries ?? []).map((entry) => entry.name),
      ) ?? [];
    expect(listedNames).toContain("expired fact");
    expect(listedNames).toContain("old fact");
    expect(listedNames).toContain("stale fact");

    const read = fake.tools.get("dual_mem_read");
    for (const name of ["expired fact", "old fact", "stale fact"]) {
      const found = (await read?.execute(
        `read-${name}`,
        { scope: "global", name },
        undefined,
        undefined,
        ctx,
      )) as ToolResult | undefined;
      expect(found?.isError).not.toBe(true);
      expect(found?.details?.found?.entry?.name).toBe(name);
    }

    const search = await runCommand(fake, "search expired body", ctx);
    expect(search).toContain("expired fact");
  });
});
