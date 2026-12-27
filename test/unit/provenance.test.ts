/**
 * Provenance sidecar storage: store-relative keys, fail-closed reads, locked
 * atomic mutations, move/delete attribution and reset.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hostScopedPath } from "../../src/host-file.js";
import {
  ProvenanceStore,
  provenanceKey,
  provenanceLevel,
  resolveProvenance,
} from "../../src/provenance.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-provenance-"));
  roots.push(root);
  const dataDir = join(root, "data");
  await mkdir(dataDir, { recursive: true });
  const entriesDir = join(dataDir, "global", "entries");
  const selfDir = join(dataDir, "domains", "self", "local__project", "entries");
  const sharedDir = join(dataDir, "domains", "shared", "pi-plugin", "entries");
  return { root, dataDir, entriesDir, selfDir, sharedDir, store: new ProvenanceStore(dataDir) };
}

describe("ProvenanceStore", () => {
  it("records sidecar entries under store-relative keys", async () => {
    const { dataDir, entriesDir, selfDir, sharedDir, store } = await setup();
    await expect(
      store.record({ dir: entriesDir, name: "alpha" }, "manual", "upsert"),
    ).resolves.toEqual({ ok: true });
    await expect(
      store.record({ dir: selfDir, name: "beta" }, "manual", "confirm"),
    ).resolves.toEqual({ ok: true });
    await expect(
      store.record({ dir: sharedDir, name: "gamma" }, "model", "curate-model"),
    ).resolves.toEqual({ ok: true });

    const state = await store.read();
    expect(state.ok).toBe(true);
    expect(state.path).toBe(hostScopedPath(dataDir, "provenance", ".json"));
    expect(state.records["global/entries/alpha"]).toMatchObject({
      level: "manual",
      source: "upsert",
      createdAt: expect.any(String),
    });
    expect(state.records["domains/self/local__project/entries/beta"]).toMatchObject({
      level: "manual",
      source: "confirm",
    });
    expect(state.records["domains/shared/pi-plugin/entries/gamma"]).toMatchObject({
      level: "model",
      source: "curate-model",
    });
    expect(provenanceKey(dataDir, entriesDir, "alpha")).toBe("global/entries/alpha");
    expect(resolveProvenance(state, dataDir, entriesDir, "alpha")).toEqual(
      state.records["global/entries/alpha"],
    );
    expect(provenanceLevel(state, dataDir, entriesDir, "alpha")).toBe("manual");

    const raw = JSON.parse(await readFile(state.path, "utf8"));
    expect(raw).toMatchObject({ version: 1 });
    expect(raw.entries["global/entries/alpha"]).toEqual(state.records["global/entries/alpha"]);
  });

  it("fails closed when missing or damaged and does not overwrite damage on record", async () => {
    const { dataDir, entriesDir, store } = await setup();
    const missing = await store.read();
    expect(missing.ok).toBe(false);
    expect(missing.records).toEqual({});
    expect(missing.message).toContain(store.path);
    expect(provenanceLevel(missing, dataDir, entriesDir, "alpha")).toBe("capture");

    await writeFile(store.path, "{not json", "utf8");
    const damaged = await store.read();
    expect(damaged.ok).toBe(false);
    expect(damaged.records).toEqual({});
    expect(damaged.message).toContain(store.path);
    expect(
      await store.record({ dir: entriesDir, name: "alpha" }, "manual", "upsert"),
    ).toMatchObject({ ok: false });
    expect(await readFile(store.path, "utf8")).toBe("{not json");

    await writeFile(
      store.path,
      JSON.stringify({
        version: 1,
        entries: { "global/entries/alpha": { level: "trusted", source: "upsert", createdAt: "" } },
      }),
      "utf8",
    );
    expect((await store.read()).ok).toBe(false);

    await expect(store.reset([{ dir: entriesDir, name: "alpha" }])).resolves.toEqual({ ok: true });
    const repaired = await store.read();
    expect(repaired.ok).toBe(true);
    expect(repaired.records["global/entries/alpha"]).toMatchObject({
      level: "manual",
      source: "legacy",
    });
    expect(provenanceLevel(repaired, dataDir, entriesDir, "alpha")).toBe("manual");
  });

  it("moves attribution with the entry and removes it on delete", async () => {
    const { entriesDir, sharedDir, store } = await setup();
    await store.record({ dir: entriesDir, name: "alpha" }, "manual", "upsert");
    const before = (await store.read()).records["global/entries/alpha"];
    if (before === undefined) throw new Error("missing fixture record");

    await expect(
      store.move({ dir: entriesDir, name: "alpha" }, { dir: sharedDir, name: "alpha" }),
    ).resolves.toEqual({ ok: true });
    const moved = await store.read();
    expect(moved.records["global/entries/alpha"]).toBeUndefined();
    expect(moved.records["domains/shared/pi-plugin/entries/alpha"]).toEqual(before);

    // A move whose source has no record must not leave a stale trusted target record behind.
    await store.record({ dir: sharedDir, name: "beta" }, "manual", "upsert");
    await store.move({ dir: entriesDir, name: "beta" }, { dir: sharedDir, name: "beta" });
    expect((await store.read()).records["domains/shared/pi-plugin/entries/beta"]).toBeUndefined();

    await store.remove({ dir: sharedDir, name: "alpha" });
    expect((await store.read()).records["domains/shared/pi-plugin/entries/alpha"]).toBeUndefined();
  });

  it("serializes concurrent record calls and reset drops removed entries", async () => {
    const { entriesDir, store } = await setup();
    const names = Array.from({ length: 6 }, (_, index) => `entry-${index}`);
    const outcomes = await Promise.all(
      names.map((name) => store.record({ dir: entriesDir, name }, "manual", "upsert")),
    );
    expect(outcomes.every((outcome) => outcome.ok)).toBe(true);
    const state = await store.read();
    expect(state.ok).toBe(true);
    expect(Object.keys(state.records).sort()).toEqual(
      names.map((name) => `global/entries/${name}`).sort(),
    );

    await expect(store.reset([{ dir: entriesDir, name: "entry-0" }])).resolves.toEqual({
      ok: true,
    });
    const reset = await store.read();
    expect(Object.keys(reset.records)).toEqual(["global/entries/entry-0"]);
    expect(reset.records["global/entries/entry-0"]).toMatchObject({
      level: "manual",
      source: "legacy",
    });
  });
});
