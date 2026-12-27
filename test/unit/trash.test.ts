/**
 * Trash lifecycle (ADR-0111): EntryStore deletion moves entry files into the
 * sibling trash directory unchanged; restore moves them back without
 * overwriting an existing entry; purge empties the trash directory.
 */
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EntryStore } from "../../src/entry-store.js";
import { listTrash, purgeTrash, restoreTrash, trashDirFor } from "../../src/trash.js";

let root: string;
let entriesDir: string;
let store: EntryStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-trash-"));
  entriesDir = join(root, "entries");
  store = new EntryStore({ dir: entriesDir, bodyLimit: 4_000, descriptionLimit: 200 });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("EntryStore delete to trash", () => {
  it("moves a deleted entry file into the sibling trash directory unchanged", async () => {
    const added = await store.upsert({
      name: "fact",
      description: "A fact",
      type: "gotcha",
      body: "Body stays identical.",
    });
    if (!added.ok) throw new Error("expected ok");
    const before = await readFile(added.value.file, "utf8");

    const deleted = await store.delete("fact");
    expect(deleted.ok).toBe(true);
    expect(existsSync(added.value.file)).toBe(false);
    expect((await store.read()).entries).toHaveLength(0);

    const trashed = await listTrash(entriesDir);
    expect(trashed).toHaveLength(1);
    expect(trashed[0]).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z-fact\.md$/);
    expect(trashDirFor(entriesDir)).toBe(join(root, "trash"));
    const content = await readFile(join(trashDirFor(entriesDir), trashed[0] ?? ""), "utf8");
    expect(content).toBe(before);
  });

  it("moves entries deleted through deleteExactUnlocked to trash", async () => {
    await store.upsert({ name: "lock fact", type: "gotcha", body: "body" });
    const deleted = await store.withLibraryLock(() => store.deleteExactUnlocked("lock fact"));
    expect(deleted.ok).toBe(true);
    expect((await store.read()).entries).toHaveLength(0);
    expect(await listTrash(entriesDir)).toHaveLength(1);
  });
});

describe("trash restore and purge", () => {
  it("restores a trashed entry back into entries/", async () => {
    const added = await store.upsert({ name: "restore me", type: "gotcha", body: "old body" });
    if (!added.ok) throw new Error("expected ok");
    const before = await readFile(added.value.file, "utf8");
    const deleted = await store.delete("restore me");
    expect(deleted.ok).toBe(true);
    const trashed = await listTrash(entriesDir);
    expect(trashed).toHaveLength(1);

    const restored = await restoreTrash(entriesDir, trashed[0] ?? "");
    expect(restored.ok).toBe(true);
    if (restored.ok) {
      expect(restored.value.name).toBe("restore me");
      expect(restored.value.file).toBe(added.value.file);
      expect(restored.value.message).toContain("Restored");
    }
    expect(await listTrash(entriesDir)).toHaveLength(0);
    expect(await readFile(added.value.file, "utf8")).toBe(before);
    expect((await store.read()).entries.map((entry) => entry.name)).toEqual(["restore me"]);
  });

  it("refuses to overwrite an existing entry on restore and keeps the trashed file", async () => {
    await store.upsert({ name: "fact", type: "gotcha", body: "first body" });
    await store.delete("fact");
    const trashed = await listTrash(entriesDir);
    expect(trashed).toHaveLength(1);
    await store.upsert({ name: "fact", type: "gotcha", body: "newer body" });

    const restored = await restoreTrash(entriesDir, trashed[0] ?? "");
    expect(restored.ok).toBe(false);
    if (!restored.ok) expect(restored.code).toBe("E_CONFLICT");
    expect(await listTrash(entriesDir)).toEqual(trashed);
    expect((await store.read()).entries[0]?.body).toBe("newer body");
  });

  it("reports a missing trashed file without changing entries", async () => {
    const restored = await restoreTrash(entriesDir, "missing.md");
    expect(restored.ok).toBe(false);
    if (!restored.ok) expect(restored.code).toBe("E_NO_MATCH");
  });

  it("purges every trashed entry and leaves active entries untouched", async () => {
    await store.upsert({ name: "one", type: "gotcha", body: "1" });
    await store.upsert({ name: "two", type: "gotcha", body: "2" });
    await store.upsert({ name: "keep", type: "gotcha", body: "kept" });
    await store.delete("one");
    await store.delete("two");
    expect(await listTrash(entriesDir)).toHaveLength(2);

    const purged = await purgeTrash(entriesDir);
    expect(purged.ok).toBe(true);
    if (purged.ok) expect(purged.value.removed).toBe(2);
    expect(await listTrash(entriesDir)).toEqual([]);
    const state = await store.read();
    expect(state.entries.map((entry) => entry.name)).toEqual(["keep"]);

    const again = await purgeTrash(entriesDir);
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.value.removed).toBe(0);
  });
});
