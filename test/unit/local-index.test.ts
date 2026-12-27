/**
 * Local SQLite FTS5 index lifecycle: cache location, incremental sync,
 * rebuild after corruption and fallback-safe search.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type IndexedEntry,
  listLocalIndexFiles,
  localIndexPath,
  localIndexStatus,
  openLocalIndex,
  type SearchIndex,
} from "../../src/local-index.js";

const roots: string[] = [];
const originalCache = process.env.XDG_CACHE_HOME;

afterEach(async () => {
  if (originalCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = originalCache;
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-index-"));
  roots.push(root);
  process.env.XDG_CACHE_HOME = join(root, "cache");
  const dataDir = join(root, "data");
  await mkdir(dataDir, { recursive: true });
  return dataDir;
}

function open(dataDir: string): SearchIndex {
  const index = openLocalIndex(dataDir);
  if (index === undefined) throw new Error("expected local index to open");
  return index;
}

function entry(id: string, overrides: Partial<IndexedEntry> = {}): IndexedEntry {
  return {
    id,
    library: "global",
    domain: "",
    scope: "global",
    name: id,
    description: `description for ${id}`,
    body: "body alpha beta",
    path: `global/${id}`,
    updatedAt: 1,
    ...overrides,
  };
}

describe("local index", () => {
  it("lives outside the data directory and searches synced entries", async () => {
    const dataDir = await setup();
    const path = localIndexPath(dataDir);
    expect(path.startsWith(dataDir)).toBe(false);
    const index = open(dataDir);
    const report = index.sync([entry("alpha"), entry("beta", { body: "gamma" })]);
    expect(report.added).toBe(2);
    const hits = index.search("alpha", {}, 10);
    expect(hits.map((hit) => hit.id)).toContain("alpha");
    expect(index.status().builtAt).toBeDefined();
    index.close();
    expect(existsSync(path)).toBe(true);
    expect(listLocalIndexFiles().length).toBeGreaterThan(0);
  });

  it("only rewrites changed entries on the second sync", async () => {
    const dataDir = await setup();
    const index = open(dataDir);
    index.sync([entry("alpha")]);
    const second = index.sync([entry("alpha"), entry("fresh")]);
    expect(second.unchanged).toBe(1);
    expect(second.added).toBe(1);
    const third = index.sync([entry("alpha", { body: "changed" })]);
    expect(third.updated).toBe(1);
    expect(third.removed).toBe(1);
    index.close();
  });

  it("rebuilds a corrupt index file on open", async () => {
    const dataDir = await setup();
    const path = localIndexPath(dataDir);
    const first = open(dataDir);
    first.sync([entry("alpha")]);
    first.close();
    await writeFile(path, "not a sqlite file");
    const rebuilt = openLocalIndex(dataDir);
    expect(rebuilt).toBeDefined();
    if (rebuilt === undefined) return;
    expect(rebuilt.status().entries).toBe(0);
    rebuilt.sync([entry("alpha")]);
    expect(rebuilt.search("alpha", {}, 5).length).toBe(1);
    rebuilt.close();
    expect(await readFile(path)).toBeTruthy();
  });

  it("recreates the index when the file is deleted", async () => {
    const dataDir = await setup();
    const path = localIndexPath(dataDir);
    const first = open(dataDir);
    first.sync([entry("alpha")]);
    first.close();
    await rm(path);
    const second = open(dataDir);
    expect(second.status().entries).toBe(0);
    second.sync([entry("alpha")]);
    expect(second.search("alpha", {}, 5).length).toBe(1);
    second.close();
  });

  it("searches Chinese terms shorter than three characters", async () => {
    const dataDir = await setup();
    const index = open(dataDir);
    index.sync([
      entry("chinese", {
        name: "同步策略",
        description: "解决同步冲突时不要自动覆盖",
        body: "中文内容",
      }),
    ]);
    expect(index.search("同步", {}, 5).map((hit) => hit.id)).toContain("chinese");
    expect(index.search("同步冲", {}, 5).map((hit) => hit.id)).toContain("chinese");
    expect(index.search("不存在", {}, 5)).toHaveLength(0);
    index.close();
  });

  it("caches embeddings per provider signature and content hash", async () => {
    const dataDir = await setup();
    const index = open(dataDir);
    index.writeEmbeddings("provider-a", [{ contentHash: "h1", vector: [0.5, 0.25] }]);
    const cached = index.readEmbeddings("provider-a", ["h1", "missing"]);
    expect(cached.get("h1")).toEqual([0.5, 0.25]);
    expect(cached.has("missing")).toBe(false);
    expect(index.readEmbeddings("provider-b", ["h1"]).size).toBe(0);
    index.close();
    const reopened = open(dataDir);
    expect(reopened.readEmbeddings("provider-a", ["h1"]).get("h1")).toEqual([0.5, 0.25]);
    reopened.close();
  });

  it("reports status without creating an index", async () => {
    const dataDir = await setup();
    const before = localIndexStatus(dataDir);
    expect(before.available).toBe(true);
    expect(before.reason).toBe("not built yet");
    expect(existsSync(localIndexPath(dataDir))).toBe(false);
    const index = open(dataDir);
    index.sync([entry("alpha")]);
    const status = index.status();
    expect(status.entries).toBe(1);
    expect(status.builtAt).toBeDefined();
    index.close();
    const after = localIndexStatus(dataDir);
    expect(after.available).toBe(true);
    expect(after.entries).toBe(1);
    expect(after.builtAt).toBe(status.builtAt);
  });
});
