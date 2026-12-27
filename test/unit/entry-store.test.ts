import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EntryStore } from "../../src/entry-store.js";
import { atomicWrite } from "../../src/file-lock.js";

let root: string;
let dir: string;
let store: EntryStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-entry-store-"));
  dir = join(root, "entries");
  store = new EntryStore({ dir, bodyLimit: 4_000, descriptionLimit: 200 });
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("EntryStore.upsert", () => {
  it("adds an entry as one frontmatter file and derives the index", async () => {
    const result = await store.upsert({
      name: "rtk lint 分两步",
      description: "先 lint:check 再 eslint",
      type: "workflow",
      body: "rtk lint 分两步 — 先 lint:check 再 eslint",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.action).toBe("added");
    const files = await readdir(dir);
    expect(files.filter((file) => file.endsWith(".md"))).toHaveLength(1);
    const text = await readFile(join(dir, files[0] ?? ""), "utf8");
    expect(text).toMatch(
      /^---\nname: rtk lint 分两步\ndescription: 先 lint:check 再 eslint\ntype: workflow\n/,
    );
    const state = await store.read();
    expect(state.indexUsage).toBe("workflow:\n- rtk lint 分两步 — 先 lint:check 再 eslint".length);
    expect(state.entries[0]?.body ?? "").toContain("先 lint:check");
  });

  it("preserves hand-written supersedes and validUntil across a replacement", async () => {
    const added = await store.upsert({
      name: "lifecycle fact",
      type: "gotcha",
      body: "first",
      supersedes: "old fact",
      validUntil: "2999-01-01",
    });
    expect(added.ok).toBe(true);
    const replaced = await store.upsert({ name: "lifecycle fact", type: "gotcha", body: "second" });
    expect(replaced.ok).toBe(true);
    const [entry] = (await store.read()).entries;
    expect(entry?.body).toBe("second");
    expect(entry?.supersedes).toBe("old fact");
    expect(entry?.validUntil).toBe("2999-01-01");
  });

  it("keeps the previous entry file when an atomic replace fails", async () => {
    const added = await store.upsert({ name: "fact", type: "gotcha", body: "old body" });
    if (!added.ok) throw new Error("expected ok");
    const before = await readFile(added.value.file, "utf8");
    await expect(
      atomicWrite(added.value.file, "replacement", {
        rename: async () => {
          throw new Error("rename failed");
        },
      }),
    ).rejects.toThrow("rename failed");
    expect(await readFile(added.value.file, "utf8")).toBe(before);
    expect((await readdir(dir)).filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("replaces by exact name and keeps the creation timestamp", async () => {
    await store.upsert({ name: "fact", type: "gotcha", body: "old body" });
    const before = await store.read();
    const created = before.entries[0]?.createdAt;
    const result = await store.upsert({ name: "fact", type: "gotcha", body: "new body" });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.action).toBe("replaced");
      expect(result.value.previous?.body).toBe("old body");
    }
    const after = await store.read();
    expect(after.entries[0]?.body ?? "").toBe("new body");
    expect(after.entries[0]?.createdAt).toBe(created);
    expect(after.entries).toHaveLength(1);
  });

  it("does not rewrite an unchanged entry", async () => {
    const first = await store.upsert({ name: "fact", type: "gotcha", body: "same body" });
    if (!first.ok) throw new Error("expected ok");
    const before = await readFile(first.value.file, "utf8");
    const second = await store.upsert({ name: "fact", type: "gotcha", body: "same body" });
    expect(second.ok).toBe(true);
    if (second.ok) expect(second.value.action).toBe("unchanged");
    expect(await readFile(first.value.file, "utf8")).toBe(before);
  });

  it("bounds derived index lines using its description limit", async () => {
    const limited = new EntryStore({ dir, bodyLimit: 4_000, descriptionLimit: 20 });
    await limited.upsert({ name: "limited", type: "gotcha", body: "b".repeat(100) });
    const state = await limited.read();
    expect(state.entries[0]?.description).toBeUndefined();
    expect(state.indexUsage).toBe("gotcha:\n- limited — ".length + 20);
  });

  it("refuses a body over the limit and leaves the library unchanged", async () => {
    const small = new EntryStore({ dir, bodyLimit: 20, descriptionLimit: 200 });
    await small.upsert({ name: "kept", type: "gotcha", body: "keep me" });
    const result = await small.upsert({ name: "too long", type: "gotcha", body: "x".repeat(21) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("E_INVALID");
    const state = await small.read();
    expect(state.entries.map((entry) => entry.name)).toEqual(["kept"]);
  });

  it("refuses an over-limit name and description", async () => {
    const longName = "n".repeat(121);
    const result = await store.upsert({ name: longName, type: "gotcha", body: "body" });
    expect(result.ok).toBe(false);
    const longDescription = "d".repeat(201);
    const described = await store.upsert({
      name: "ok",
      type: "gotcha",
      body: "body",
      description: longDescription,
    });
    expect(described.ok).toBe(false);
    expect((await store.read()).entries).toHaveLength(0);
  });

  it("drops punctuation that would otherwise end the name", async () => {
    const result = await store.upsert({
      name: "背景与目的：",
      type: "convention",
      body: "Keep it.",
    });
    expect(result.ok).toBe(true);
    const read = await store.read();
    expect(read.entries[0]?.name).toBe("背景与目的");
  });

  it("rejects an empty name or body", async () => {
    expect((await store.upsert({ name: "", type: "gotcha", body: "b" })).ok).toBe(false);
    expect((await store.upsert({ name: "x", type: "gotcha", body: "  \n  " })).ok).toBe(false);
    expect((await store.upsert({ name: "x", type: "gotcha", body: "b", description: "" })).ok).toBe(
      false,
    );
  });

  it("disambiguates slug collisions with a numeric suffix", async () => {
    // Two names that map to the same slug: "a/b" and "a_b" both clean to "a_b".
    await store.upsert({ name: "a/b", type: "gotcha", body: "first" });
    await store.upsert({ name: "a_b", type: "gotcha", body: "second" });
    const state = await store.read();
    expect(state.entries.map((entry) => entry.name).sort()).toEqual(["a/b", "a_b"]);
    const files = (await readdir(dir)).filter((file) => file.endsWith(".md"));
    expect(files).toHaveLength(2);
  });
});

describe("EntryStore.delete", () => {
  it("deletes by exact name", async () => {
    const added = await store.upsert({ name: "fact", type: "gotcha", body: "body" });
    if (!added.ok) throw new Error("expected ok");
    const result = await store.delete("fact");
    expect(result.ok).toBe(true);
    const state = await store.read();
    expect(state.entries).toHaveLength(0);
    expect(state.indexUsage).toBe(0);
  });

  it("falls back to a unique substring match on name or body", async () => {
    await store.upsert({ name: "unique name", type: "gotcha", body: "plain body" });
    const result = await store.delete("unique");
    expect(result.ok).toBe(true);
    expect((await store.read()).entries).toHaveLength(0);
  });

  it("rejects an ambiguous or missing query and changes nothing", async () => {
    await store.upsert({ name: "one", type: "gotcha", body: "shared text" });
    await store.upsert({ name: "two", type: "gotcha", body: "shared text" });
    const ambiguous = await store.delete("shared text");
    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) {
      expect(ambiguous.code).toBe("E_AMBIGUOUS");
      expect(ambiguous.candidates).toHaveLength(2);
    }
    const missing = await store.delete("nope");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.code).toBe("E_NO_MATCH");
      expect(missing.candidates).toHaveLength(2);
    }
    expect((await store.read()).entries).toHaveLength(2);
  });
});

describe("EntryStore.read", () => {
  it("orders entries by category order, then creation time", async () => {
    await store.upsert({
      name: "late gotcha",
      type: "gotcha",
      body: "b1",
      createdAt: "2026-01-02T00:00:00.000Z",
    });
    await store.upsert({
      name: "early gotcha",
      type: "gotcha",
      body: "b2",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    await store.upsert({
      name: "a preference",
      type: "preference",
      body: "b3",
      createdAt: "2026-01-03T00:00:00.000Z",
    });
    await store.upsert({
      name: "a workflow",
      type: "workflow",
      body: "b4",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    const state = await store.read();
    expect(state.entries.map((entry) => entry.name)).toEqual([
      "a preference",
      "early gotcha",
      "late gotcha",
      "a workflow",
    ]);
  });

  it("reports an invalid hand-edited file instead of throwing", async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "broken.md"), "no frontmatter here\n", "utf8");
    const state = await store.read();
    expect(state.entries).toHaveLength(0);
    expect(state.invalid).toHaveLength(1);
    expect(state.invalid[0]?.file ?? "").toContain("broken.md");
    expect(state.indexUsage).toBe(0);
  });

  it("ignores .bak files when reading", async () => {
    const added = await store.upsert({ name: "fact", type: "gotcha", body: "body" });
    if (!added.ok) throw new Error("expected ok");
    await store.upsert({ name: "fact", type: "gotcha", body: "body two" });
    await writeFile(join(dir, "fact.md.bak"), "stale backup\n", "utf8");
    const state = await store.read();
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]?.body ?? "").toBe("body two");
    expect(added.value.file).toContain("fact");
    expect(state.invalid).toHaveLength(0);
  });
});

describe("EntryStore concurrency", () => {
  it("fails with a lock timeout when another session holds the lock", async () => {
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}.lock`, "other-process\n", "utf8");
    await expect(
      store.upsert({ name: "locked", type: "gotcha", body: "cannot write" }),
    ).rejects.toThrow(/Another session is writing/);
    const state = await store.read();
    expect(state.entries).toHaveLength(0);
  });

  it("serializes concurrent writes without losing entries", async () => {
    const writes = Array.from({ length: 8 }, (_, index) =>
      store.upsert({ name: `entry ${index}`, type: "gotcha", body: `body ${index}` }),
    );
    const results = await Promise.all(writes);
    expect(results.every((result) => result.ok)).toBe(true);
    const state = await store.read();
    expect(state.entries).toHaveLength(8);
    expect(state.invalid).toHaveLength(0);
  });
});

describe("EntryStore index budget", () => {
  it("refuses a write that would push the index past its budget", async () => {
    const budgeted = new EntryStore({
      dir,
      bodyLimit: 4_000,
      descriptionLimit: 200,
      indexLimit: 45,
    });
    const first = await budgeted.upsert({ name: "one", type: "gotcha", body: "first fact" });
    expect(first.ok).toBe(true);
    const second = await budgeted.upsert({ name: "two", type: "gotcha", body: "second fact" });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.code).toBe("E_CAPACITY");
      expect(second.message).toContain("45-character budget");
    }
    expect((await budgeted.read()).entries).toHaveLength(1);
  });

  it("refuses a growing update while the index is over budget, allows a shrinking one", async () => {
    await store.upsert({
      name: "a",
      description: "short description",
      type: "gotcha",
      body: "fact",
    });
    const budgeted = new EntryStore({
      dir,
      bodyLimit: 4_000,
      descriptionLimit: 200,
      indexLimit: 30,
    });
    const grow = await budgeted.upsert({
      name: "a",
      description: "a much longer description that grows the index",
      type: "gotcha",
      body: "fact",
    });
    expect(grow.ok).toBe(false);
    const shrink = await budgeted.upsert({
      name: "a",
      description: "s",
      type: "gotcha",
      body: "fact",
    });
    expect(shrink.ok).toBe(true);
  });
});

describe("EntryStore dry run", () => {
  it("plans the same upsert action and record as the live store without writing", async () => {
    const seeded = await store.upsert({
      name: "fact",
      description: "old description",
      type: "gotcha",
      body: "old body",
    });
    if (!seeded.ok) throw new Error("expected ok");
    const before = await readFile(seeded.value.file, "utf8");

    const dry = await store.beginDryRun();
    const planned = dry.planUpsert({
      name: "fact",
      description: "new description",
      type: "gotcha",
      body: "new body",
    });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.value.action).toBe("replaced");
    if (planned.value.action !== "replaced") return;
    expect(planned.value.previous.body).toBe("old body");
    expect(await readFile(seeded.value.file, "utf8")).toBe(before);
    expect(dry.indexUsage).toBe(planned.value.indexUsage);

    const live = await store.upsert({
      name: "fact",
      description: "new description",
      type: "gotcha",
      body: "new body",
    });
    if (!live.ok) throw new Error("expected ok");
    expect(live.value.action).toBe(planned.value.action);
    expect(planned.value.entry).toMatchObject({
      name: "fact",
      description: "new description",
      type: "gotcha",
      body: "new body",
    });
    expect(live.value.entry).toMatchObject({
      name: "fact",
      description: "new description",
      type: "gotcha",
      body: "new body",
    });
  });

  it("reports unchanged upserts exactly like the live store", async () => {
    const seeded = await store.upsert({ name: "stable", type: "gotcha", body: "stable body" });
    if (!seeded.ok) throw new Error("expected ok");
    const dry = await store.beginDryRun();
    const planned = dry.planUpsert({ name: "stable", type: "gotcha", body: "stable body" });
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(planned.value.action).toBe("unchanged");

    const live = await store.upsert({ name: "stable", type: "gotcha", body: "stable body" });
    expect(live.ok).toBe(true);
    if (!live.ok) return;
    expect(live.value.action).toBe("unchanged");
    expect(planned.value.entry).toEqual(live.value.entry);
  });

  it("deletes exact names in memory and applies the bundle-level index budget", async () => {
    await store.upsert({ name: "one", type: "gotcha", body: "first fact" });
    const dry = await store.beginDryRun();
    expect(dry.deleteExact("missing").ok).toBe(false);
    const deleted = dry.deleteExact("one");
    expect(deleted.ok).toBe(true);
    if (deleted.ok) expect(deleted.value.deleted.name).toBe("one");
    expect(dry.indexUsage).toBe(0);
    expect((await store.read()).entries).toHaveLength(1);

    const budgeted = new EntryStore({
      dir,
      bodyLimit: 4_000,
      descriptionLimit: 200,
      indexLimit: 45,
    });
    const first = await budgeted.upsert({ name: "one", type: "gotcha", body: "first fact" });
    expect(first.ok).toBe(true);
    const budgetDry = await budgeted.beginDryRun();
    const second = budgetDry.planUpsert({ name: "two", type: "gotcha", body: "second fact" });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    budgetDry.applyUpsert(second.value);
    const budget = budgetDry.checkIndexBudget();
    expect(budget.ok).toBe(false);
    if (!budget.ok) expect(budget.message).toContain("The bundle would grow the index");
  });
});

describe("EntryStore with an absent directory", () => {
  it("reads an absent directory as an empty library", async () => {
    const state = await store.read();
    expect(state.entries).toEqual([]);
    expect(state.indexUsage).toBe(0);
  });

  it("creates the directory on the first write", async () => {
    const result = await store.upsert({ name: "first", type: "gotcha", body: "written first" });
    expect(result.ok).toBe(true);
    expect((await readdir(dir)).filter((file) => file.endsWith(".md"))).toHaveLength(1);
  });
});

describe("EntryStore content safety", () => {
  it("rejects invisible format characters with the code point", async () => {
    const result = await store.upsert({
      name: "zero width",
      type: "gotcha",
      body: "bad \u200B text",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("E_UNSAFE_CONTENT");
      expect(result.message).toContain("invisible-char");
      expect(result.message).toContain("body");
      expect(result.message).toContain("U+200B");
    }
    expect((await store.read()).entries).toHaveLength(0);
  });

  it("rejects tag-like fragments in names, descriptions and bodies", async () => {
    const results = [
      await store.upsert({
        name: "bad </dual-mem-global>",
        type: "gotcha",
        body: "fact",
      }),
      await store.upsert({
        name: "bad",
        description: "<dual-mem-guidance>",
        type: "gotcha",
        body: "fact",
      }),
      await store.upsert({
        name: "bad",
        type: "gotcha",
        body: "<other-section>fact</other-section>",
      }),
    ];
    for (const result of results) {
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.code).toBe("E_UNSAFE_CONTENT");
        expect(result.message).toContain("tag-fragment");
      }
    }
    expect((await store.read()).entries).toHaveLength(0);
  });

  it("keeps legitimate angle brackets round-tripping", async () => {
    const result = await store.upsert({
      name: "List<T> and 2>&1",
      description: "see List<T> and 2>&1",
      type: "gotcha",
      body: "Use List<T> and 2>&1.",
    });
    expect(result.ok).toBe(true);
    const state = await store.read();
    expect(state.entries[0]?.name).toBe("List<T> and 2>&1");
    expect(state.entries[0]?.description).toBe("see List<T> and 2>&1");
    expect(state.entries[0]?.body).toBe("Use List<T> and 2>&1.");
  });
});

describe("EntryStore sync conflict copies", () => {
  const copyName = "fact.sync-conflict-20261224-004145-ABCD123.md";

  async function seedCanonical(body: string): Promise<string> {
    const added = await store.upsert({ name: "fact", type: "gotcha", body });
    if (!added.ok) throw new Error("expected ok");
    return added.value.file;
  }

  it("deletes an identical conflict copy on the next write", async () => {
    const file = await seedCanonical("same body");
    const copyPath = join(dir, copyName);
    await writeFile(copyPath, await readFile(file, "utf8"), "utf8");

    const before = await store.read();
    expect(before.conflicts).toEqual([]);
    expect(before.entries).toHaveLength(1);

    const updated = await store.upsert({ name: "other", type: "gotcha", body: "another body" });
    expect(updated.ok).toBe(true);
    expect((await readdir(dir)).filter((name) => name.includes(".sync-conflict-"))).toEqual([]);
    expect((await store.read()).conflicts).toEqual([]);
  });

  it("keeps a diverging copy untouched and reports it as a conflict", async () => {
    const file = await seedCanonical("canonical body");
    const copyPath = join(dir, copyName);
    const copyText = (await readFile(file, "utf8")).replace("canonical body", "copy body");
    await writeFile(copyPath, copyText, "utf8");
    const canonicalBefore = await readFile(file, "utf8");

    const state = await store.read();
    expect(state.entries.map((entry) => entry.body)).toEqual(["canonical body"]);
    expect(state.conflicts).toHaveLength(1);
    expect(state.conflicts[0]).toMatchObject({
      file,
      copies: [copyPath],
      reason: "entry content differs",
    });

    const updated = await store.upsert({ name: "other", type: "gotcha", body: "another body" });
    expect(updated.ok).toBe(true);
    expect(await readFile(file, "utf8")).toBe(canonicalBefore);
    expect(await readFile(copyPath, "utf8")).toBe(copyText);
    expect((await store.read()).conflicts).toHaveLength(1);
  });

  it("does not treat a copy with only different timestamps as a conflict", async () => {
    const file = await seedCanonical("same body");
    const copyPath = join(dir, copyName);
    const copyText = (await readFile(file, "utf8")).replace(
      /modified: .*/,
      "modified: 2026-12-24T00:41:45.000Z",
    );
    await writeFile(copyPath, copyText, "utf8");
    expect((await store.read()).conflicts).toEqual([]);
    const updated = await store.upsert({ name: "other", type: "gotcha", body: "another body" });
    expect(updated.ok).toBe(true);
    expect((await readdir(dir)).filter((name) => name.includes(".sync-conflict-"))).toEqual([]);
  });
});
