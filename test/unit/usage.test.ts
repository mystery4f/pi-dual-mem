/**
 * Usage sidecar storage: store-relative keys, counters, best-effort damaged
 * file recovery, move/delete attribution, concurrency and reset.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostScopedPath } from "../../src/host-file.js";
import { UsageStore, usageKey } from "../../src/usage.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-usage-"));
  roots.push(root);
  const dataDir = join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const entriesDir = join(dataDir, "global", "entries");
  const selfDir = join(dataDir, "domains", "self", "local__project", "entries");
  const sharedDir = join(dataDir, "domains", "shared", "pi-plugin", "entries");
  return { root, dataDir, entriesDir, selfDir, sharedDir, store: new UsageStore(dataDir) };
}

describe("UsageStore", () => {
  it("counts injections, reads and lists under store-relative keys", async () => {
    const { root, dataDir, entriesDir, selfDir, store } = await setup();
    await store.recordInjections([
      { dir: entriesDir, name: "alpha" },
      { dir: selfDir, name: "beta" },
      { dir: entriesDir, name: "alpha" },
    ]);
    await store.recordRead(entriesDir, "alpha");
    await store.recordLists(entriesDir, ["alpha", "gamma", "gamma"]);
    const summary = await store.read();
    expect(summary.path).toBe(hostScopedPath(dataDir, "usage", ".json"));
    expect(Object.keys(summary.entries).sort()).toEqual([
      "domains/self/local__project/entries/beta",
      "global/entries/alpha",
      "global/entries/gamma",
    ]);
    expect(summary.entries["global/entries/alpha"]).toMatchObject({
      injections: 1,
      reads: 1,
      lists: 1,
    });
    expect(summary.entries["domains/self/local__project/entries/beta"]).toMatchObject({
      injections: 1,
      reads: 0,
      lists: 0,
    });
    expect(summary.entries["global/entries/gamma"]).toMatchObject({
      injections: 0,
      reads: 0,
      lists: 1,
    });
    expect(summary.entries["global/entries/alpha"]?.lastUsedAt).toEqual(expect.any(String));
    expect(usageKey(dataDir, entriesDir, "alpha")).toBe("global/entries/alpha");
    const raw = await readFile(summary.path, "utf8");
    expect(raw).not.toContain(root);
    expect(JSON.parse(raw)).toMatchObject({ version: 1 });
  });

  it("treats a damaged file as empty and rebuilds it on the next write", async () => {
    const { entriesDir, store } = await setup();
    await writeFile(store.path, "{not json", "utf8");
    expect((await store.read()).entries).toEqual({});
    await store.recordRead(entriesDir, "alpha");
    expect((await store.read()).entries).toEqual({
      "global/entries/alpha": expect.objectContaining({
        injections: 0,
        reads: 1,
        lists: 0,
      }),
    });
    await writeFile(
      store.path,
      JSON.stringify({ version: 1, entries: { bad: { reads: -1 } } }),
      "utf8",
    );
    expect((await store.read()).entries).toEqual({});
  });

  it("moves counters with the entry and deletes the key on delete", async () => {
    const { entriesDir, sharedDir, store } = await setup();
    await store.recordInjections([{ dir: entriesDir, name: "alpha" }]);
    await store.recordRead(entriesDir, "alpha");
    const before = await store.read();
    const original = before.entries["global/entries/alpha"];
    await store.moveEntry(entriesDir, sharedDir, "alpha");
    const moved = await store.read();
    expect(moved.entries["global/entries/alpha"]).toBeUndefined();
    expect(moved.entries["domains/shared/pi-plugin/entries/alpha"]).toEqual(original);
    await store.deleteEntry(sharedDir, "alpha");
    expect((await store.read()).entries).toEqual({});
  });

  it("serialises concurrent counter updates through the lock", async () => {
    const { entriesDir, store } = await setup();
    await Promise.all(Array.from({ length: 6 }, () => store.recordRead(entriesDir, "alpha")));
    expect((await store.read()).entries["global/entries/alpha"]).toMatchObject({ reads: 6 });
  });

  it("inspects readable and damaged sidecars without rewriting them", async () => {
    const { dataDir, entriesDir, store } = await setup();
    await store.recordRead(entriesDir, "alpha");
    const goodPath = store.path;
    const badPath = join(dataDir, "usage-damaged-host.json");
    await writeFile(badPath, "{not json", "utf8");
    const before = await readFile(goodPath, "utf8");
    const inspection = await store.inspect();
    expect(inspection.path).toBe(goodPath);
    expect(inspection.files).toEqual([
      { path: badPath, status: "damaged" },
      { path: goodPath, status: "ok" },
    ]);
    expect(await readFile(goodPath, "utf8")).toBe(before);
    await rm(goodPath, { force: true });
    await rm(badPath, { force: true });
    expect((await store.inspect()).files).toEqual([]);
  });

  it("removes the usage file on reset", async () => {
    const { entriesDir, store } = await setup();
    await store.recordRead(entriesDir, "alpha");
    await store.reset();
    expect((await store.read()).entries).toEqual({});
    await expect(readFile(store.path, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    await store.reset();
  });
});
