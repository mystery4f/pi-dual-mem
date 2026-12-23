/**
 * Host-scoped sidecar files: naming, directory listing, and cross-host merged
 * reads for change logs, usage counters, provenance and dream activity.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ChangeLog } from "../../src/changes.js";
import { DreamProjectActivityStore } from "../../src/dream-activity.js";
import {
  hostScopedName,
  hostScopedPath,
  hostSlug,
  isHostScopedFileName,
  isSyncConflictName,
  listHostScopedFiles,
} from "../../src/host-file.js";
import { encodeProjectKey } from "../../src/project-key.js";
import { ProvenanceStore, provenanceKey } from "../../src/provenance.js";
import { UsageStore } from "../../src/usage.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-host-file-"));
  roots.push(root);
  const dataDir = join(root, "data");
  await mkdir(dataDir, { recursive: true });
  return { root, dataDir, entriesDir: join(dataDir, "global", "entries") };
}

describe("host file naming", () => {
  it("lowercases hostnames and collapses unsafe runs into hyphens", () => {
    expect(hostSlug("MCR-Arch")).toBe("mcr-arch");
    expect(hostSlug("My Desk_Laptop.local")).toBe("my-desk-laptop-local");
    expect(hostScopedName("changes", ".jsonl", "MCR-Arch")).toBe("changes-mcr-arch.jsonl");
    expect(hostScopedPath("/data", "usage", ".json", "MCR-Arch")).toBe(
      join("/data", "usage-mcr-arch.json"),
    );
  });

  it("matches host-scoped and legacy names but not Syncthing conflicts", () => {
    expect(isHostScopedFileName("changes.jsonl", "changes", ".jsonl")).toBe(true);
    expect(isHostScopedFileName("changes-mcr-arch.jsonl", "changes", ".jsonl")).toBe(true);
    expect(isHostScopedFileName("changes-.jsonl", "changes", ".jsonl")).toBe(false);
    expect(isHostScopedFileName("changes-other.txt", "changes", ".jsonl")).toBe(false);
    expect(isSyncConflictName("changes-mcr-arch.sync-conflict-20260101-120000-ABC.jsonl")).toBe(
      true,
    );
    expect(
      isHostScopedFileName("changes-mcr-arch.sync-conflict-20260101.jsonl", "changes", ".jsonl"),
    ).toBe(false);
  });

  it("lists every host file and the legacy file, skipping conflicts", async () => {
    const { dataDir } = await setup();
    await writeFile(join(dataDir, "usage.json"), "{}");
    await writeFile(join(dataDir, "usage-mcr-arch.json"), "{}");
    await writeFile(join(dataDir, "usage-other.json"), "{}");
    await writeFile(join(dataDir, "usage-mcr-arch.sync-conflict-20260101.json"), "{}");
    await writeFile(join(dataDir, "other.json"), "{}");
    const files = await listHostScopedFiles(dataDir, "usage", ".json");
    expect(files.map((file) => file.slice(dataDir.length + 1)).sort()).toEqual([
      "usage-mcr-arch.json",
      "usage-other.json",
      "usage.json",
    ]);
  });
});

describe("ChangeLog cross-host merge", () => {
  it("writes the local host file and merges every host file with the legacy file", async () => {
    const { dataDir } = await setup();
    const log = new ChangeLog(dataDir);
    expect(log.filePath).toBe(hostScopedPath(dataDir, "changes", ".jsonl"));

    const record = (id: string, timestamp: string) => ({
      id,
      timestamp,
      scope: "global",
      operation: "upsert",
      oldContent: null,
      newContent: id,
      oldCategory: null,
      newCategory: "convention",
      name: id,
    });
    const writeLines = async (name: string, records: unknown[]) => {
      await writeFile(join(dataDir, name), `${records.map((r) => JSON.stringify(r)).join("\n")}\n`);
    };
    await writeLines("changes-other.jsonl", [
      record("b", "2026-01-02T00:00:00.000Z"),
      record("dup", "2026-01-04T00:00:00.000Z"),
    ]);
    await writeLines("changes.jsonl", [
      record("c", "2026-01-01T00:00:00.000Z"),
      record("dup", "2026-01-05T00:00:00.000Z"),
    ]);
    await writeLines("changes-mcr-arch.sync-conflict-20260101.jsonl", [
      record("conflict", "2026-01-06T00:00:00.000Z"),
    ]);

    const appended = await log.append({
      scope: "global",
      operation: "upsert",
      oldContent: null,
      newContent: "local",
      oldCategory: null,
      newCategory: "convention",
      name: "local",
    });
    const merged = await log.read();
    expect(merged.map((entry) => entry.id)).not.toContain("conflict");
    expect(merged.map((entry) => entry.id).filter((id) => id === "dup")).toHaveLength(1);
    expect(merged.map((entry) => entry.id)).toContain(appended.id);
    expect(merged.map((entry) => entry.id)).toContain("b");
    expect(merged.map((entry) => entry.id)).toContain("c");
    expect(merged.map((entry) => entry.timestamp)).toEqual(
      [...merged.map((entry) => entry.timestamp)].sort(),
    );
    const localText = await readFile(join(dataDir, hostScopedName("changes", ".jsonl")), "utf8");
    expect(localText.trim().split("\n")).toHaveLength(1);
  });
});

describe("UsageStore cross-host merge", () => {
  it("sums counters across hosts, reads the legacy file, and writes only local counts", async () => {
    const { dataDir, entriesDir } = await setup();
    const store = new UsageStore(dataDir);
    expect(store.path).toBe(hostScopedPath(dataDir, "usage", ".json"));

    await writeFile(
      join(dataDir, "usage-other.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "global/entries/a": {
            injections: 2,
            reads: 1,
            lists: 0,
            lastUsedAt: "2026-01-01T00:00:00.000Z",
          },
        },
      }),
    );
    await writeFile(
      join(dataDir, "usage.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "global/entries/a": {
            injections: 1,
            reads: 2,
            lists: 1,
            lastUsedAt: "2026-01-03T00:00:00.000Z",
          },
        },
      }),
    );
    await writeFile(
      join(dataDir, "usage-other.sync-conflict-20260101.json"),
      JSON.stringify({
        version: 1,
        entries: { "global/entries/a": { injections: 99, reads: 99, lists: 99 } },
      }),
    );

    await store.recordRead(entriesDir, "a");
    const local = JSON.parse(await readFile(store.path, "utf8")) as {
      entries: Record<string, { injections: number; reads: number; lists: number }>;
    };
    expect(local.entries["global/entries/a"]).toMatchObject({ injections: 0, reads: 1, lists: 0 });

    const summary = await store.read();
    expect(summary.path).toBe(store.path);
    const entry = summary.entries["global/entries/a"];
    expect(entry).toMatchObject({ injections: 3, reads: 4, lists: 1 });
    expect(Date.parse(entry?.lastUsedAt ?? "")).toBeGreaterThan(
      Date.parse("2026-01-03T00:00:00.000Z"),
    );

    await store.reset();
    const remaining = await listHostScopedFiles(dataDir, "usage", ".json");
    expect(remaining).toEqual([]);
    expect(Object.keys((await store.read()).entries)).toEqual([]);
  });
});

describe("ProvenanceStore cross-host merge", () => {
  it("keeps the newest createdAt per key across hosts and skips conflicts", async () => {
    const { dataDir, entriesDir } = await setup();
    const store = new ProvenanceStore(dataDir);
    expect(store.path).toBe(hostScopedPath(dataDir, "provenance", ".json"));

    await writeFile(
      join(dataDir, "provenance-other.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "global/entries/a": {
            level: "manual",
            source: "upsert",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
          "global/entries/b": {
            level: "capture",
            source: "legacy",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
      }),
    );
    await writeFile(
      join(dataDir, "provenance.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "global/entries/a": {
            level: "model",
            source: "curate-model",
            createdAt: "2026-01-05T00:00:00.000Z",
          },
          "global/entries/c": {
            level: "manual",
            source: "confirm",
            createdAt: "2026-01-02T00:00:00.000Z",
          },
        },
      }),
    );
    await writeFile(
      join(dataDir, "provenance-other.sync-conflict-20260101.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "global/entries/c": {
            level: "capture",
            source: "legacy",
            createdAt: "2027-01-01T00:00:00.000Z",
          },
        },
      }),
    );

    const merged = await store.read();
    expect(merged.ok).toBe(true);
    expect(merged.records["global/entries/a"]).toMatchObject({
      level: "model",
      source: "curate-model",
      createdAt: "2026-01-05T00:00:00.000Z",
    });
    expect(merged.records["global/entries/b"]).toMatchObject({ level: "capture" });
    expect(merged.records["global/entries/c"]).toMatchObject({
      level: "manual",
      source: "confirm",
    });

    await expect(store.record({ dir: entriesDir, name: "b" }, "manual", "upsert")).resolves.toEqual(
      { ok: true },
    );
    const afterWrite = await store.read();
    const keyB = provenanceKey(dataDir, entriesDir, "b");
    expect(afterWrite.records[keyB]?.level).toBe("manual");
    expect(Date.parse(afterWrite.records[keyB]?.createdAt ?? "")).toBeGreaterThan(
      Date.parse("2026-01-01T00:00:00.000Z"),
    );
  });

  it("accepts sidecars whose entries object is empty", async () => {
    const { dataDir } = await setup();
    await writeFile(
      join(dataDir, hostScopedName("provenance", ".json")),
      JSON.stringify({ version: 1, entries: {} }),
    );
    const state = await new ProvenanceStore(dataDir).read();
    expect(state.ok).toBe(true);
    expect(state.records).toEqual({});
  });

  it("fails closed when only conflict files exist", async () => {
    const { dataDir } = await setup();
    await writeFile(
      join(dataDir, "provenance-mcr-arch.sync-conflict-20260101.json"),
      JSON.stringify({
        version: 1,
        entries: {
          "global/entries/a": {
            level: "manual",
            source: "upsert",
            createdAt: "2026-01-01T00:00:00.000Z",
          },
        },
      }),
    );
    const state = await new ProvenanceStore(dataDir).read();
    expect(state.ok).toBe(false);
    expect(Object.keys(state.records)).toEqual([]);
  });
});

describe("DreamProjectActivityStore cross-host merge", () => {
  it("reads the newest marker from every host and writes to the local host file", async () => {
    const { dataDir } = await setup();
    const store = new DreamProjectActivityStore(dataDir);
    const projectKey = "local__project";
    const encoded = encodeProjectKey(projectKey);
    const dir = join(dataDir, "dreams", "activity");
    await mkdir(dir, { recursive: true });
    expect(store.pathFor(projectKey)).toBe(join(dir, hostScopedName(encoded, ".json")));

    const marker = (revision: number, updatedAt: string, observedAtMs: number) => ({
      version: 1,
      projectKey,
      revision,
      lastSettleAt: updatedAt,
      lastSettleSessionId: `session-${revision}`,
      activityKey: "activity",
      captureCount: revision,
      observedAtMs,
      updatedAt,
    });
    await writeFile(
      join(dir, `${encoded}-other.json`),
      JSON.stringify(marker(5, "2026-02-01T00:00:00.000Z", 200)),
    );
    await writeFile(
      join(dir, `${encoded}-other.sync-conflict-20260101.json`),
      JSON.stringify(marker(99, "2027-01-01T00:00:00.000Z", 999)),
    );

    const loaded = await store.load(projectKey);
    expect(loaded?.revision).toBe(5);

    const next = await store.recordSettled({
      projectKey,
      sessionId: "local-session",
      activityKey: "activity",
      captureCount: 6,
      now: () => new Date("2026-03-01T00:00:00.000Z"),
      observedAtMs: 300,
    });
    expect(next.revision).toBe(6);
    const local = JSON.parse(await readFile(store.pathFor(projectKey), "utf8")) as {
      revision: number;
    };
    expect(local.revision).toBe(6);
    expect((await store.load(projectKey))?.revision).toBe(6);
  });
});
