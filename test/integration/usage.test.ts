/**
 * Integration contract for ADR-0022 usage counters: injections count only new
 * snapshots, reads/lists count only successful model-visible output, move and
 * delete carry keys, and status exposes/resets the sidecar without counting
 * human commands.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { encodeProjectKey, resolveProjectIdentity } from "../../src/project-key.js";
import { ProvenanceStore } from "../../src/provenance.js";
import { type UsageEntry, UsageStore } from "../../src/usage.js";
import { seedProjectConfig, seedUserConfig } from "../support/config.js";
import {
  createBeforeAgentStartEvent,
  createFakeContext,
  createFakePi,
  type FakePi,
} from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-usage-int-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...settings });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  const ctx = createFakeContext({ cwd: root, sessionId: "usage-session" });
  return { root, dataDir, agentDir, fake, ctx };
}

async function usageEntries(dataDir: string): Promise<Readonly<Record<string, UsageEntry>>> {
  return (await new UsageStore(dataDir).read()).entries;
}

function globalKey(name: string): string {
  return `global/entries/${name}`;
}

function selfEntry(
  entries: Readonly<Record<string, UsageEntry>>,
  name: string,
): UsageEntry | undefined {
  const match = Object.entries(entries).find(
    ([key]) => key.startsWith("domains/self/") && key.endsWith(`/entries/${name}`),
  );
  return match?.[1];
}

async function writeManualEntry(
  dataDir: string,
  dir: string,
  slug: string,
  name: string,
  type: string,
  body: string,
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, `${slug}.md`),
    `---\nname: ${name}\ndescription: ${name} entry\ntype: ${type}\ncreated: 2026-12-14T10:00:00.000Z\n---\n\n${body}\n`,
    "utf8",
  );
  await new ProvenanceStore(dataDir).record({ dir, name }, "manual", "upsert");
}

async function callTool(
  fake: FakePi,
  ctx: ReturnType<typeof createFakeContext>,
  toolName: string,
  params: Record<string, unknown>,
): Promise<{ isError?: boolean } | undefined> {
  const tool = fake.tools.get(toolName);
  return (await tool?.execute(`call-${toolName}`, params, undefined, undefined, ctx)) as
    | { isError?: boolean }
    | undefined;
}

async function save(
  fake: FakePi,
  ctx: ReturnType<typeof createFakeContext>,
  params: Record<string, unknown>,
): Promise<void> {
  const result = await callTool(fake, ctx, "dual_mem_upsert", params);
  if (result?.isError === true) throw new Error(`upsert failed: ${JSON.stringify(params)}`);
}

async function runCommand(
  fake: FakePi,
  ctx: ReturnType<typeof createFakeContext>,
  args: string,
): Promise<string> {
  const command = fake.commands.get("dual-mem") as {
    handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
  };
  await command.handler(args, ctx as unknown as ExtensionCommandContext);
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

describe("usage counters integration", () => {
  it("counts injections only when a new snapshot is created", async () => {
    const { dataDir, fake, ctx } = await setup();
    await save(fake, ctx, { scope: "global", category: "preference", name: "alpha", content: "a" });
    await save(fake, ctx, { category: "preference", name: "beta", content: "b" });

    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), ctx);
    let entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toMatchObject({ injections: 1, reads: 0, lists: 0 });
    expect(selfEntry(entries, "beta")).toMatchObject({ injections: 1, reads: 0, lists: 0 });

    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), ctx);
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]?.injections).toBe(1);
    expect(selfEntry(entries, "beta")?.injections).toBe(1);

    await runCommand(fake, ctx, "refresh");
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]?.injections).toBe(2);
    expect(selfEntry(entries, "beta")?.injections).toBe(2);

    await fake.emit("session_compact", { type: "session_compact" }, ctx);
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]?.injections).toBe(3);
    expect(selfEntry(entries, "beta")?.injections).toBe(3);
  });

  it("records only returned list rows and unique successful reads", async () => {
    const { dataDir, fake, ctx } = await setup();
    await save(fake, ctx, { scope: "global", category: "preference", name: "alpha", content: "a" });
    await save(fake, ctx, { scope: "global", category: "preference", name: "beta", content: "b" });
    await save(fake, ctx, { scope: "global", category: "preference", name: "gamma", content: "c" });
    await save(fake, ctx, {
      scope: "global",
      category: "preference",
      name: "shared one",
      content: "d",
    });
    await save(fake, ctx, {
      scope: "global",
      category: "preference",
      name: "shared two",
      content: "e",
    });
    await save(fake, ctx, { category: "preference", name: "delta", content: "f" });

    await callTool(fake, ctx, "dual_mem_read", {});
    let entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toMatchObject({ reads: 0, lists: 1 });
    expect(entries[globalKey("beta")]).toMatchObject({ reads: 0, lists: 1 });
    expect(selfEntry(entries, "delta")).toMatchObject({ reads: 0, lists: 1 });

    await callTool(fake, ctx, "dual_mem_list_memories", {
      scope: "global",
      sort: "name",
      limit: 1,
      offset: 0,
      includeBody: true,
    });
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]?.lists).toBe(2);
    expect(entries[globalKey("beta")]?.lists).toBe(1);
    expect(entries[globalKey("gamma")]?.lists).toBe(1);

    await callTool(fake, ctx, "dual_mem_read", { name: "alpha" });
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toMatchObject({ reads: 1, lists: 2 });

    const beforeFailure = await usageEntries(dataDir);
    const ambiguous = await callTool(fake, ctx, "dual_mem_read", { name: "shared" });
    expect(ambiguous?.isError).toBe(true);
    const missing = await callTool(fake, ctx, "dual_mem_read", { name: "no such entry" });
    expect(missing?.isError).toBe(true);
    const badList = await callTool(fake, ctx, "dual_mem_list_memories", { limit: 0 });
    expect(badList?.isError).toBe(true);
    expect(await usageEntries(dataDir)).toEqual(beforeFailure);
  });

  it("moves and deletes keys without counting tools, and undo does not restore them", async () => {
    const { dataDir, fake, ctx } = await setup();
    await save(fake, ctx, { scope: "global", category: "preference", name: "alpha", content: "a" });
    await save(fake, ctx, { category: "preference", name: "beta", content: "b" });
    await callTool(fake, ctx, "dual_mem_read", {});
    await callTool(fake, ctx, "dual_mem_read", { name: "beta" });
    let entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toMatchObject({ injections: 0, reads: 0, lists: 1 });
    expect(selfEntry(entries, "beta")).toMatchObject({ injections: 0, reads: 1, lists: 1 });

    await save(fake, ctx, {
      scope: "global",
      category: "preference",
      name: "alpha",
      content: "a2",
    });
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toMatchObject({ reads: 0, lists: 1 });

    await callTool(fake, ctx, "dual_mem_move", { from: "self", to: "global", name: "beta" });
    entries = await usageEntries(dataDir);
    expect(selfEntry(entries, "beta")).toBeUndefined();
    expect(entries[globalKey("beta")]).toMatchObject({ reads: 1, lists: 1 });

    await callTool(fake, ctx, "dual_mem_delete", { scope: "global", name: "alpha" });
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toBeUndefined();
    expect(entries[globalKey("beta")]).toMatchObject({ reads: 1, lists: 1 });

    await runCommand(fake, ctx, "undo");
    entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toBeUndefined();
  });

  it("prints per-library counters, usage file path, and resets via status reset", async () => {
    const { dataDir, fake, ctx } = await setup();
    await save(fake, ctx, { scope: "global", category: "preference", name: "alpha", content: "a" });
    await save(fake, ctx, { scope: "global", category: "preference", name: "beta", content: "b" });
    await save(fake, ctx, { scope: "global", category: "preference", name: "gamma", content: "c" });
    await save(fake, ctx, { category: "preference", name: "delta", content: "d" });
    const store = new UsageStore(dataDir);
    const globalDir = join(dataDir, "global", "entries");
    await store.recordInjections([{ dir: globalDir, name: "alpha" }]);
    await store.recordRead(globalDir, "alpha");
    await store.recordLists(globalDir, ["alpha", "beta"]);
    await callTool(fake, ctx, "dual_mem_read", { name: "delta" });

    const before = await readFile(store.path, "utf8");
    const status = await runCommand(fake, ctx, "status");
    expect(status).toContain("  counters: injections 1 · reads 1 · lists 2 · never read 1");
    expect(status).toContain("  counters: injections 0 · reads 1 · lists 0 · never read 0");
    const lastUsedLines = status.split("\n").filter((line) => line.trim().startsWith("last used:"));
    expect(lastUsedLines.length).toBeGreaterThanOrEqual(2);
    expect(lastUsedLines.some((line) => !line.trim().endsWith("never"))).toBe(true);
    expect(status).toContain(`usage file: ${store.path}`);
    await runCommand(fake, ctx, "show");
    await runCommand(fake, ctx, "audit");
    expect(await readFile(store.path, "utf8")).toBe(before);

    const reset = await runCommand(fake, ctx, "status reset");
    expect(reset).toContain(`Deleted usage counters: ${store.path}`);
    await expect(readFile(store.path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });

    const afterReset = await runCommand(fake, ctx, "status");
    expect(afterReset).toContain("  counters: injections 0 · reads 0 · lists 0 · never read 3");
    expect(afterReset).toContain(`usage file: ${store.path}`);
  });
  it("does not count entries hidden by the injection budget", async () => {
    const { root, dataDir, fake, ctx } = await setup({
      limits: { injection: 10 },
      domains: { definitions: { "pi-plugin": "Pi plugin work" } },
    });
    await seedProjectConfig(root, { domains: { active: ["pi-plugin"] } });
    await writeManualEntry(
      dataDir,
      join(dataDir, "global", "entries"),
      "alpha",
      "alpha",
      "preference",
      "a",
    );
    await writeManualEntry(
      dataDir,
      join(
        dataDir,
        "domains",
        "self",
        encodeProjectKey((await resolveProjectIdentity(root)).key),
        "entries",
      ),
      "beta",
      "beta",
      "preference",
      "b",
    );
    await writeManualEntry(
      dataDir,
      join(dataDir, "domains", "pi-plugin", "entries"),
      "gamma",
      "gamma",
      "convention",
      "shared fact long enough to exceed the tiny injection budget",
    );

    await fake.emit("before_agent_start", createBeforeAgentStartEvent(), ctx);
    const entries = await usageEntries(dataDir);
    expect(entries[globalKey("alpha")]).toMatchObject({ injections: 1, reads: 0, lists: 0 });
    expect(selfEntry(entries, "beta")).toMatchObject({ injections: 1, reads: 0, lists: 0 });
    expect(Object.keys(entries).some((key) => key.endsWith("/gamma"))).toBe(false);
  });
});
