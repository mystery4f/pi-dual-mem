/**
 * `/dual-mem trash` handler: listing across resolved libraries, restore by
 * entry name or trash file name without overwriting, and confirmed purge.
 */
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { completeMemoryArgs } from "../../src/commands/memory-autocomplete.js";
import { COMMAND_USAGE } from "../../src/commands/memory-grammar.js";
import type { MemoryCommandOptions } from "../../src/commands/memory-options.js";
import { handleTrash } from "../../src/commands/memory-trash.js";
import { EntryStore } from "../../src/entry-store.js";
import { listTrash } from "../../src/trash.js";
import { createFakeContext } from "../support/fake-pi.js";

let root: string;
let profileDir: string;
let globalDir: string;
let selfDir: string;
let sharedDir: string;
let globalStore: EntryStore;
let selfStore: EntryStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-trash-cmd-"));
  profileDir = join(root, "profile", "entries");
  globalDir = join(root, "global", "entries");
  selfDir = join(root, "domains", "self", "local", "entries");
  sharedDir = join(root, "domains", "shared", "rust", "entries");
  const opts = { bodyLimit: 4_000, descriptionLimit: 200 };
  globalStore = new EntryStore({ dir: globalDir, ...opts });
  selfStore = new EntryStore({ dir: selfDir, ...opts });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function options(overrides: Partial<MemoryCommandOptions> = {}): MemoryCommandOptions {
  return {
    domainStores: {
      resolveAll: async () => [
        { location: "profile", store: { dir: profileDir } },
        { location: "global", store: { dir: globalDir } },
        { location: "rust", store: { dir: sharedDir } },
        { location: "self", store: { dir: selfDir } },
      ],
    } as never,
    snapshots: {} as never,
    ensureConfig: () => ({ domainDefinitions: { rust: { description: "Rust work" } } }) as never,
    ...overrides,
  };
}

function context(confirmResponses: boolean[] = [], hasUI = true) {
  return createFakeContext({ confirmResponses, hasUI }) as unknown as ExtensionCommandContext & {
    testUi: ReturnType<typeof createFakeContext>["testUi"];
  };
}

function lastMessage(ctx: ReturnType<typeof context>): string {
  return ctx.testUi.notifications.at(-1)?.message ?? "";
}

describe("/dual-mem trash listing", () => {
  it("reports an empty trash across all libraries", async () => {
    const ctx = context();
    await handleTrash(ctx, options(), []);
    expect(lastMessage(ctx)).toBe("Trash is empty across all libraries.");
  });

  it("lists trashed entries from every library with their names and files", async () => {
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "a" });
    await globalStore.delete("alpha");
    await selfStore.upsert({ name: "beta", type: "gotcha", body: "b" });
    await selfStore.delete("beta");

    const ctx = context();
    await handleTrash(ctx, options(), ["list"]);
    const message = lastMessage(ctx);
    expect(message).toContain("Trash: 2 entries across all libraries");
    expect(message).toContain("Global memory:");
    expect(message).toContain("alpha");
    expect(message).toContain("This project (self domain):");
    expect(message).toContain("beta");
    expect(message).toContain("/dual-mem trash restore <name>");
  });
});

describe("/dual-mem trash restore", () => {
  it("restores a trashed entry by entry name and triggers onChanged", async () => {
    await selfStore.upsert({ name: "beta", type: "gotcha", body: "b" });
    await selfStore.delete("beta");
    let changed = 0;
    const ctx = context();
    await handleTrash(
      ctx,
      options({
        onChanged: async () => {
          changed += 1;
        },
      }),
      ["restore", "beta"],
    );
    expect(lastMessage(ctx)).toContain('Restored "beta"');
    expect(changed).toBe(1);
    expect((await selfStore.read()).entries.map((entry) => entry.name)).toEqual(["beta"]);
    expect(await listTrash(selfDir)).toEqual([]);
  });

  it("restores by exact trash file name", async () => {
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "a" });
    await globalStore.delete("alpha");
    const trashed = await listTrash(globalDir);
    const ctx = context();
    await handleTrash(ctx, options(), ["restore", trashed[0] ?? ""]);
    expect(lastMessage(ctx)).toContain('Restored "alpha"');
    expect(await listTrash(globalDir)).toEqual([]);
    expect((await globalStore.read()).entries).toHaveLength(1);
  });

  it("refuses an ambiguous name across libraries without restoring anything", async () => {
    await globalStore.upsert({ name: "same", type: "gotcha", body: "g" });
    await globalStore.delete("same");
    await selfStore.upsert({ name: "same", type: "gotcha", body: "s" });
    await selfStore.delete("same");
    const ctx = context();
    await handleTrash(ctx, options(), ["restore", "same"]);
    expect(lastMessage(ctx)).toContain("matches 2 trashed entries");
    expect(await listTrash(globalDir)).toHaveLength(1);
    expect(await listTrash(selfDir)).toHaveLength(1);
  });

  it("reports an existing target instead of overwriting it", async () => {
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "first" });
    await globalStore.delete("alpha");
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "replacement" });
    const ctx = context();
    await handleTrash(ctx, options(), ["restore", "alpha"]);
    expect(lastMessage(ctx)).toContain("already exists");
    expect(lastMessage(ctx)).toContain("left untouched");
    expect(await listTrash(globalDir)).toHaveLength(1);
    expect((await globalStore.read()).entries[0]?.body).toBe("replacement");
  });

  it("reports no match for an unknown name", async () => {
    const ctx = context();
    await handleTrash(ctx, options(), ["restore", "missing"]);
    expect(lastMessage(ctx)).toBe('No trashed entry matches "missing". Nothing was restored.');
  });
});

describe("/dual-mem trash purge", () => {
  it("refuses without interactive UI and deletes nothing", async () => {
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "a" });
    await globalStore.delete("alpha");
    const ctx = context([], false);
    await handleTrash(ctx, options(), ["purge"]);
    expect(lastMessage(ctx)).toContain("requires interactive confirmation");
    expect(await listTrash(globalDir)).toHaveLength(1);
  });

  it("asks for confirmation and keeps files when cancelled", async () => {
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "a" });
    await globalStore.delete("alpha");
    const ctx = context([false]);
    await handleTrash(ctx, options(), ["purge"]);
    expect(ctx.testUi.confirmPrompts).toHaveLength(1);
    expect(ctx.testUi.confirmPrompts[0]?.title).toBe("Purge trash?");
    expect(lastMessage(ctx)).toBe("Trash purge cancelled; nothing was deleted.");
    expect(await listTrash(globalDir)).toHaveLength(1);
  });

  it("purges every trashed file after confirmation", async () => {
    await globalStore.upsert({ name: "alpha", type: "gotcha", body: "a" });
    await globalStore.delete("alpha");
    await selfStore.upsert({ name: "beta", type: "gotcha", body: "b" });
    await selfStore.delete("beta");
    const ctx = context([true]);
    await handleTrash(ctx, options(), ["purge"]);
    expect(lastMessage(ctx)).toBe("Purged 2 trashed entries.");
    expect(await listTrash(globalDir)).toEqual([]);
    expect(await listTrash(selfDir)).toEqual([]);
    expect(existsSync(join(root, "global", "trash"))).toBe(false);
  });

  it("reports an already empty trash without asking for confirmation", async () => {
    const ctx = context([true]);
    await handleTrash(ctx, options(), ["purge"]);
    expect(ctx.testUi.confirmPrompts).toEqual([]);
    expect(lastMessage(ctx)).toBe("Trash is already empty; nothing was deleted.");
  });

  it("shows usage for invalid arguments", async () => {
    const ctx = context();
    await handleTrash(ctx, options(), ["bogus"]);
    expect(lastMessage(ctx)).toBe("Usage: /dual-mem trash [list|restore <name>|purge]");
  });
});

describe("trash command completion and usage text", () => {
  it("offers trash subcommands and documents the command", () => {
    const items = options();
    const values = (completeMemoryArgs("trash ", items) ?? []).map((item) => item.value);
    expect(values).toEqual(["list", "restore", "purge"]);
    expect(COMMAND_USAGE).toContain("/dual-mem trash [list|restore <name>|purge]");
  });
});
