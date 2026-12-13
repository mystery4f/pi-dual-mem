/**
 * Tool-level contract tests for dual_mem_read and dual_mem_delete, plus the
 * capacity error surfaced through dual_mem_upsert.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-tool-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const fake = createFakePi({ "pi-dual-mem": { dataDir, ...settings } });
  piDualMemExtension(fake.api);
  return { root, dataDir, fake };
}

function textOf(result: { content: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content.map((item) => item.text ?? "").join("\n") ?? "";
}

describe("dual_mem_read", () => {
  it("reads both stores grouped by category and reports usage", async () => {
    const { root, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "read-setup-1",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    await upsert?.execute(
      "read-setup-2",
      { scope: "project", category: "architecture", content: "uses vitest" },
      undefined,
      undefined,
      ctx,
    );

    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute("read-1", {}, undefined, undefined, ctx);
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Global memory");
    expect(text).toContain("Project memory");
    expect(text).toContain("- [preference] use pnpm");
    expect(text).toContain("- [architecture] uses vitest");
    expect(text).toContain("characters");
    const details = result?.details as {
      stores: Array<{ scope: string; entries: unknown[]; usage: number; charLimit: number }>;
    };
    expect(details.stores.map((store) => store.scope)).toEqual(["global", "project"]);
    expect(details.stores[0]?.entries).toHaveLength(1);
    expect(details.stores[0]?.usage).toBeGreaterThan(0);
  });

  it("reads only the requested scope", async () => {
    const { root, fake } = await setup();
    const read = fake.tools.get("dual_mem_read");
    const result = await read?.execute(
      "read-2",
      { scope: "global" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Global memory");
    expect(text).not.toContain("Project memory");
  });
});

describe("dual_mem_delete", () => {
  it("returns candidates and keeps the file unchanged for an ambiguous query", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "delete-setup-1",
      { scope: "global", category: "preference", content: "use pnpm always" },
      undefined,
      undefined,
      ctx,
    );
    await upsert?.execute(
      "delete-setup-2",
      { scope: "global", category: "convention", content: "use pnpm in CI" },
      undefined,
      undefined,
      ctx,
    );
    const file = join(dataDir, "global", "MEMORY.md");
    const before = await readFile(file, "utf8");

    const del = fake.tools.get("dual_mem_delete");
    const result = await del?.execute(
      "delete-1",
      { scope: "global", query: "pnpm" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Candidates:",
    );
    const details = result?.details as { candidates?: string[] };
    expect(details.candidates).toHaveLength(2);
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("deletes one entry by a unique substring", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "delete-setup-3",
      { scope: "global", category: "preference", content: "use pnpm always" },
      undefined,
      undefined,
      ctx,
    );

    const del = fake.tools.get("dual_mem_delete");
    const result = await del?.execute(
      "delete-2",
      { scope: "global", query: "always" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).not.toContain(
      "use pnpm always",
    );
  });
});

describe("dual_mem_upsert capacity", () => {
  it("rejects an over-limit entry without suggesting deletion", async () => {
    const { root, dataDir, fake } = await setup({ globalCharLimit: 60 });
    const upsert = fake.tools.get("dual_mem_upsert");
    const ctx = createFakeContext({ cwd: root });
    await upsert?.execute(
      "capacity-1",
      { scope: "global", category: "preference", content: "abc" },
      undefined,
      undefined,
      ctx,
    );
    const before = await readFile(join(dataDir, "global", "MEMORY.md"), "utf8");
    const result = await upsert?.execute(
      "capacity-2",
      { scope: "global", category: "preference", content: "x".repeat(80) },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Memory not saved",
    );
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).not.toContain(
      "delete",
    );
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toBe(before);
  });
  it("rejects one entry over 500 characters before touching the file", async () => {
    const { root, dataDir, fake } = await setup();
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "capacity-3",
      { scope: "global", category: "gotcha", content: "x".repeat(501) },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "the limit is 500",
    );
    await expect(readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).rejects.toThrow();
  });
});

describe("write policies", () => {
  it("defers a global write until /dual-mem confirm", async () => {
    const { root, dataDir, fake } = await setup({ writePolicy: { global: "confirm" } });
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "policy-1",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    const text = textOf(result as { content: Array<{ type: string; text?: string }> });
    expect(text).toContain("Pending confirmation");
    const details = result?.details as { pendingId?: string };
    expect(details.pendingId).toMatch(/^pending-\d+$/);
    await expect(readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).rejects.toThrow();

    const command = fake.commands.get("dual-mem") as {
      handler(args: string, ctx: unknown): Promise<void>;
    };
    await command.handler(`confirm ${details.pendingId ?? ""}`, ctx);
    expect(ctx.testUi.notifications.at(-1)?.message).toContain("Saved");
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toContain(
      "- [preference] use pnpm",
    );
  });

  it("refuses writes when the scope policy is off", async () => {
    const { root, dataDir, fake } = await setup({ writePolicy: { global: "off" } });
    const upsert = fake.tools.get("dual_mem_upsert");
    const result = await upsert?.execute(
      "policy-2",
      { scope: "global", category: "preference", content: "use pnpm" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "writePolicy=off",
    );
    await expect(readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).rejects.toThrow();
  });
});

describe("dual_mem_move", () => {
  it("moves one project entry to global and appends a move record", async () => {
    const { root, dataDir, fake } = await setup();
    const ctx = createFakeContext({ cwd: root });
    const upsert = fake.tools.get("dual_mem_upsert");
    await upsert?.execute(
      "move-setup-1",
      { scope: "project", category: "architecture", content: "move me" },
      undefined,
      undefined,
      ctx,
    );

    const move = fake.tools.get("dual_mem_move");
    const result = await move?.execute(
      "move-1",
      { from: "project", to: "global", query: "move me" },
      undefined,
      undefined,
      ctx,
    );
    expect(result?.isError).toBeFalsy();
    expect(textOf(result as { content: Array<{ type: string; text?: string }> })).toContain(
      "Moved",
    );
    expect(await readFile(join(dataDir, "global", "MEMORY.md"), "utf8")).toContain(
      "- [architecture] move me",
    );
    const log = await readFile(join(dataDir, "changes.jsonl"), "utf8");
    expect(log).toContain('"operation":"move"');
    expect(log).toContain('"targetScope":"global"');
  });
});
