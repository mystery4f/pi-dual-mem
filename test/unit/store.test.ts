import { chmod, mkdir, mkdtemp, readFile, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MemoryStore } from "../../src/store.js";

let root: string;
let file: string;
let store: MemoryStore;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-store-"));
  file = join(root, "global", "MEMORY.md");
  store = new MemoryStore({ filePath: file, charLimit: 8_000 });
});

afterEach(async () => {
  await import("node:fs/promises").then(({ rm }) => rm(root, { recursive: true, force: true }));
});

describe("MemoryStore.upsert", () => {
  it("adds an entry and creates the file on first write", async () => {
    const result = await store.upsert({ category: "preference", content: "以后都用 pnpm" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.action).toBe("added");
    expect(await readFile(file, "utf8")).toBe("- [preference] 以后都用 pnpm\n");
  });

  it("does not write an exact duplicate", async () => {
    await store.upsert({ category: "preference", content: "pnpm" });
    const result = await store.upsert({ category: "preference", content: "pnpm" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.action).toBe("unchanged");
    expect((await readFile(file, "utf8")).match(/- \[preference\] pnpm/g)).toHaveLength(1);
  });

  it("replaces a unique match in place", async () => {
    await store.upsert({ category: "preference", content: "use npm" });
    const result = await store.upsert({
      category: "preference",
      content: "use pnpm",
      replaces: "use npm",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.action).toBe("replaced");
    expect(await readFile(file, "utf8")).toBe("- [preference] use pnpm\n");
  });

  it("returns an ambiguous candidate list and leaves the file unchanged", async () => {
    await store.upsert({ category: "preference", content: "use pnpm always" });
    await store.upsert({ category: "convention", content: "use pnpm in CI" });
    const before = await readFile(file, "utf8");
    const result = await store.upsert({
      category: "preference",
      content: "use bun",
      replaces: "pnpm",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("E_AMBIGUOUS");
      expect(result.candidates).toHaveLength(2);
    }
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("refuses a write over the limit and leaves the file unchanged", async () => {
    const small = new MemoryStore({ filePath: file, charLimit: 40 });
    await small.upsert({ category: "preference", content: "abc" });
    const before = await readFile(file, "utf8");
    const result = await small.upsert({ category: "preference", content: "x".repeat(40) });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("E_CAPACITY");
      expect(result.usage).toBeGreaterThan(40);
    }
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("keeps a backup of the previous file on every write", async () => {
    await store.upsert({ category: "preference", content: "first" });
    await store.upsert({ category: "preference", content: "second" });
    expect(await readFile(`${file}.bak`, "utf8")).toBe("- [preference] first\n");
  });

  it("does not modify the memory file when the backup cannot be written", async () => {
    await store.upsert({ category: "preference", content: "first" });
    await mkdir(`${file}.bak`, { recursive: true });
    const before = await readFile(file, "utf8");
    await expect(store.upsert({ category: "preference", content: "second" })).rejects.toThrow(
      /Could not create the backup/,
    );
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("fails with a lock timeout when another session holds the lock", async () => {
    await mkdir(join(root, "global"), { recursive: true });
    await writeFile(file, "- [preference] base\n", "utf8");
    await writeFile(`${file}.lock`, "99999\nnow\n", "utf8");
    const before = await readFile(file, "utf8");
    await expect(store.upsert({ category: "preference", content: "second" })).rejects.toThrow(
      /Another session is writing/,
    );
    expect(await readFile(file, "utf8")).toBe(before);
  });

  it("takes over a stale lock left by a dead process", async () => {
    await mkdir(join(root, "global"), { recursive: true });
    await writeFile(file, "- [preference] base\n", "utf8");
    const lockPath = `${file}.lock`;
    await writeFile(lockPath, "99999\nold\n", "utf8");
    const old = new Date(Date.now() - 20_000);
    await utimes(lockPath, old, old);
    const result = await store.upsert({ category: "preference", content: "second" });
    expect(result.ok).toBe(true);
    expect(await readFile(file, "utf8")).toContain("- [preference] second");
  });

  it("folds newlines into spaces", async () => {
    await store.upsert({ category: "gotcha", content: "line one\nline two" });
    expect(await readFile(file, "utf8")).toBe("- [gotcha] line one line two\n");
  });

  it("rejects entries over 500 characters", async () => {
    const result = await store.upsert({ category: "preference", content: "x".repeat(501) });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("E_INVALID");
  });

  it("preserves invalid lines when adding an entry", async () => {
    await mkdir(join(root, "global"), { recursive: true });
    await writeFile(file, "- [preference] valid\nnot a memory line\n", "utf8");
    await store.upsert({ category: "gotcha", content: "new" });
    expect(await readFile(file, "utf8")).toBe(
      "- [preference] valid\nnot a memory line\n- [gotcha] new\n",
    );
  });

  it("rejects a UTF-16 file with a conversion hint", async () => {
    await mkdir(join(root, "global"), { recursive: true });
    const buffer = Buffer.from("\uFEFF- [preference] utf16", "utf16le");
    await writeFile(file, buffer);
    await expect(store.read()).rejects.toThrow(/UTF-16/);
  });
  it("serializes concurrent writes without losing entries or leaving a partial file", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        store.upsert({ category: "preference", content: `concurrent-${index}` }),
      ),
    );
    expect(results.every((result) => result.ok)).toBe(true);
    const text = await readFile(file, "utf8");
    for (let index = 0; index < 8; index += 1) {
      expect(text).toContain(`- [preference] concurrent-${index}`);
    }
    const lines = text.split("\n").filter((line) => line !== "");
    expect(lines).toHaveLength(8);
    expect(lines.every((line) => /^- \[preference\] concurrent-\d+$/.test(line))).toBe(true);
  });

  it("keeps the original file readable after a simulated write failure", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    await store.upsert({ category: "preference", content: "original" });
    const before = await readFile(file, "utf8");
    const directory = join(root, "global");
    await chmod(directory, 0o555);
    try {
      await expect(
        store.upsert({ category: "preference", content: "should-not-land" }),
      ).rejects.toThrow();
    } finally {
      await chmod(directory, 0o755);
    }
    expect(await readFile(file, "utf8")).toBe(before);
  });
});

describe("MemoryStore.delete", () => {
  it("deletes the one matched entry", async () => {
    await store.upsert({ category: "preference", content: "use npm" });
    await store.upsert({ category: "preference", content: "use pnpm" });
    const result = await store.delete("use npm");
    expect(result.ok).toBe(true);
    expect(await readFile(file, "utf8")).toBe("- [preference] use pnpm\n");
  });
});
