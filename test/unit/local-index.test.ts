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
});
