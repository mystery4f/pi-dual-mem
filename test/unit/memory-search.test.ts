/**
 * Read-only lexical search shared by memory listing and `/dual-mem search`:
 * scope selection, ranking, snippets, truncation and fail-closed behavior.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { type DualMemConfig, loadConfig } from "../../src/config.js";
import {
  formatMemorySearchReport,
  SEARCH_RESULT_LIMIT,
  searchMemories,
} from "../../src/memory-search.js";
import { seedUserConfig } from "../support/config.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

interface SeedEntry {
  name: string;
  type?: string;
  description: string;
  body: string;
  created?: string;
  modified?: string;
  slug?: string;
}

async function seedEntry(dataDir: string, domainDir: string, entry: SeedEntry): Promise<string> {
  const dir =
    domainDir === "global"
      ? join(dataDir, "global", "entries")
      : join(dataDir, "domains", domainDir, "entries");
  await mkdir(dir, { recursive: true });
  const slug =
    entry.slug ??
    (entry.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") ||
      "entry");
  const file = join(dir, `${slug}.md`);
  const created = entry.created ?? "2026-01-01T00:00:00.000Z";
  const modified = entry.modified ?? created;
  await writeFile(
    file,
    `---\nname: ${entry.name}\ndescription: ${entry.description}\ntype: ${entry.type ?? "preference"}\ncreated: ${created}\nmodified: ${modified}\n---\n\n${entry.body}\n`,
    "utf8",
  );
  return file;
}

async function setup(createDataDir = true): Promise<{
  root: string;
  dataDir: string;
  agentDir: string;
  config: DualMemConfig;
}> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-search-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, {
    dataDir,
    project: { key: "local" },
    domains: {
      definitions: { "pi-plugin": "Plugin work", dormant: "Inactive domain" },
      defaults: ["pi-plugin"],
    },
  });
  if (createDataDir) await mkdir(dataDir, { recursive: true });
  const config = loadConfig({ agentDir, cwd: root, readOnly: true });
  return { root, dataDir, agentDir, config };
}

async function search(
  config: DualMemConfig,
  query: string,
  overrides: { limit?: number; activeDomains?: readonly string[]; projectKey?: string } = {},
) {
  return searchMemories({
    config,
    projectKey: overrides.projectKey ?? "local",
    activeDomains: overrides.activeDomains ?? config.activeDomains,
    query,
    ...(overrides.limit === undefined ? {} : { limit: overrides.limit }),
  });
}

describe("memory search", () => {
  it("searches global, active shared domains and self while excluding inactive and other projects", async () => {
    const { dataDir, config } = await setup();
    await seedEntry(dataDir, "global", {
      name: "global hit",
      description: "global scope",
      body: "needle in global",
    });
    await seedEntry(dataDir, "shared/pi-plugin", {
      name: "active hit",
      description: "active shared",
      body: "needle in pi-plugin",
    });
    await seedEntry(dataDir, "self/local", {
      name: "self hit",
      description: "self scope",
      body: "needle in self",
    });
    await seedEntry(dataDir, "shared/dormant", {
      name: "inactive hit",
      description: "inactive shared",
      body: "needle in dormant",
    });
    await seedEntry(dataDir, "self/other", {
      name: "other hit",
      description: "other project",
      body: "needle in other",
    });

    const result = await search(config, "needle");
    expect(result.ok).toBe(true);
    expect(result.terms).toEqual(["needle"]);
    expect(result.libraries.map((library) => library.location)).toEqual([
      "profile",
      "global",
      "pi-plugin",
      "self",
    ]);
    expect(result.hits.map((hit) => hit.name)).toEqual(["global hit", "active hit", "self hit"]);
    expect(result.totalMatches).toBe(3);
    expect(result.truncated).toBe(false);
    expect(result.hits.every((hit) => hit.fields.join(",") === "body")).toBe(true);
    expect(result.hits[0]?.snippet).toContain("needle");

    const report = formatMemorySearchReport(result);
    expect(report).toContain('3 matches for "needle" across profile, global, pi-plugin, self:');
    expect(report).not.toContain("inactive hit");
    expect(report).not.toContain("other hit");
  });

  it("matches CJK bigrams and returns a bounded snippet with the matched field", async () => {
    const { dataDir, config } = await setup();
    const padded = `${"前文 ".repeat(40)}记忆同步的方案${" 后文".repeat(40)}`;
    await seedEntry(dataDir, "global", {
      slug: "cjk-notes",
      name: "sync-notes",
      description: "sync notes",
      body: padded,
    });
    await seedEntry(dataDir, "global", {
      slug: "unrelated",
      name: "unrelated",
      description: "other",
      body: "nothing relevant",
    });

    const result = await search(config, "记忆同步");
    expect(result.terms).toEqual(["记忆", "忆同", "同步"]);
    expect(result.hits).toHaveLength(1);
    const hit = result.hits[0];
    expect(hit?.name).toBe("sync-notes");
    expect(hit?.fields).toContain("body");
    expect(hit?.snippet).toBeDefined();
    expect(hit?.snippet?.length).toBeLessThanOrEqual(120);
    expect(hit?.snippet).toContain("记忆");

    const report = formatMemorySearchReport(result);
    expect(report).toContain("matched body");
    expect(report).toContain("记忆同步");
  });

  it("ranks name over description over body and ignores case for Latin query tokens", async () => {
    const { dataDir, config } = await setup();
    await seedEntry(dataDir, "global", {
      slug: "body-only",
      name: "body only",
      description: "plain",
      body: "WOMBAT lives here",
      created: "2026-01-01T00:00:00.000Z",
    });
    await seedEntry(dataDir, "global", {
      slug: "description-only",
      name: "description only",
      description: "wombat in description",
      body: "nothing",
      created: "2026-01-02T00:00:00.000Z",
    });
    await seedEntry(dataDir, "global", {
      slug: "name-only",
      name: "wombat name",
      description: "plain",
      body: "nothing",
      created: "2026-01-03T00:00:00.000Z",
    });

    const result = await search(config, "WOMBAT a");
    expect(result.terms).toEqual(["wombat"]);
    expect(result.hits.map((hit) => hit.name)).toEqual([
      "wombat name",
      "description only",
      "body only",
    ]);
    expect(result.hits[0]?.fields).toEqual(["name"]);
    expect(result.hits[1]?.fields).toEqual(["description"]);
    expect(result.hits[2]?.fields).toEqual(["body"]);
    expect(result.hits[0]?.snippet).toBeUndefined();
    expect(result.hits[1]?.snippet).toBeUndefined();
    expect(result.hits[2]?.snippet).toContain("WOMBAT");
  });

  it("breaks equal-score ties deterministically and keeps results stable across calls", async () => {
    const { dataDir, config } = await setup();
    await seedEntry(dataDir, "global", {
      slug: "later",
      name: "tie later",
      description: "tiebreak shared",
      body: "nothing",
      created: "2026-02-01T00:00:00.000Z",
    });
    await seedEntry(dataDir, "global", {
      slug: "earlier",
      name: "tie earlier",
      description: "tiebreak shared",
      body: "nothing",
      created: "2026-01-01T00:00:00.000Z",
    });

    const first = await search(config, "tiebreak");
    const second = await search(config, "tiebreak");
    expect(first.hits.map((hit) => hit.name)).toEqual(["tie earlier", "tie later"]);
    expect(second.hits).toEqual(first.hits);
  });

  it("applies the fixed result limit and reports truncation", async () => {
    const { dataDir, config } = await setup();
    for (let index = 0; index < 7; index += 1) {
      await seedEntry(dataDir, "global", {
        slug: `count-${index}`,
        name: `count ${index}`,
        description: `match entry ${index}`,
        body: `match body ${index}`,
        created: `2026-01-0${index + 1}T00:00:00.000Z`,
      });
    }

    const result = await search(config, "match");
    expect(SEARCH_RESULT_LIMIT).toBe(5);
    expect(result.totalMatches).toBe(7);
    expect(result.hits).toHaveLength(5);
    expect(result.truncated).toBe(true);

    const report = formatMemorySearchReport(result);
    expect(report).toContain(
      'Showing top 5 of 7 matches for "match" across profile, global, pi-plugin, self:',
    );
  });

  it("fails closed when the data directory is missing without creating anything", async () => {
    const { dataDir, config } = await setup(false);
    const result = await search(config, "needle");

    expect(result.ok).toBe(false);
    expect(result.hits).toEqual([]);
    expect(result.libraries).toEqual([]);
    expect(result.errors[0]).toContain("not found");
    expect(result.errors[0]).toContain("created nothing");

    const report = formatMemorySearchReport(result);
    expect(report).toContain("Search problem:");
    expect(report).toContain("Nothing was searched.");
    expect(await readdir(dataDir).catch(() => null)).toBeNull();
  });

  it("reports a usage error for an empty query without touching the data directory", async () => {
    const { dataDir, config } = await setup(false);
    const result = await search(config, "   ");

    expect(result.ok).toBe(false);
    expect(result.terms).toEqual([]);
    expect(result.errors[0]).toContain("Usage: /dual-mem search <query...>");
    expect(await readdir(dataDir).catch(() => null)).toBeNull();
  });

  it("reports no matches when library directories are missing and creates no directories", async () => {
    const { dataDir, config } = await setup(true);
    const result = await search(config, "needle");

    expect(result.ok).toBe(true);
    expect(result.totalMatches).toBe(0);
    expect(result.libraries.map((library) => library.location)).toEqual([
      "profile",
      "global",
      "pi-plugin",
      "self",
    ]);
    expect(result.libraries.every((library) => library.entries === 0)).toBe(true);
    expect(formatMemorySearchReport(result)).toContain(
      'No entries matched "needle" across profile, global, pi-plugin, self.',
    );
    expect(await readdir(join(dataDir, "global")).catch(() => null)).toBeNull();
    expect(await readdir(join(dataDir, "domains")).catch(() => null)).toBeNull();
  });

  it("reports an unreadable library and fails closed while still searching readable libraries", async () => {
    const { dataDir, config } = await setup(true);
    await seedEntry(dataDir, "global", {
      name: "global hit",
      description: "readable",
      body: "needle readable",
    });
    const brokenDir = join(dataDir, "domains", "shared", "pi-plugin");
    await mkdir(brokenDir, { recursive: true });
    await writeFile(join(brokenDir, "entries"), "not a directory", "utf8");

    const result = await search(config, "needle");
    expect(result.ok).toBe(false);
    expect(result.hits.map((hit) => hit.name)).toEqual(["global hit"]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("Cannot read pi-plugin library");
    expect(
      result.libraries.find((library) => library.location === "pi-plugin")?.error,
    ).toBeDefined();
    expect(formatMemorySearchReport(result)).toContain("Search problem:");
  });
  it("accepts caller-provided filtered terms without changing default behavior", async () => {
    const { dataDir, config } = await setup();
    await seedEntry(dataDir, "global", {
      name: "pnpm installs",
      description: "package manager",
      body: "frozen lockfile",
    });
    await seedEntry(dataDir, "global", {
      name: "vitest tests",
      description: "test runner",
      body: "pnpm can also run scripts",
    });
    const base = {
      config,
      projectKey: "local",
      activeDomains: config.activeDomains,
      query: "Please help me with pnpm now",
    };
    const withTerms = await searchMemories({ ...base, terms: ["pnpm"] });
    expect(withTerms.hits.map((hit) => hit.name)).toEqual(["pnpm installs", "vitest tests"]);
    const onlyName = await searchMemories({ ...base, terms: ["vitest"] });
    expect(onlyName.hits.map((hit) => hit.name)).toEqual(["vitest tests"]);
    const defaultBehavior = await searchMemories(base);
    expect(defaultBehavior.hits.map((hit) => hit.name)).toEqual(
      withTerms.hits.map((hit) => hit.name),
    );
    const empty = await searchMemories({ ...base, terms: [] });
    expect(empty.ok).toBe(false);
    expect(empty.hits).toHaveLength(0);
  });
  it("finds Chinese entries by a two-character word", async () => {
    const { dataDir, config } = await setup();
    await seedEntry(dataDir, "global", {
      name: "同步冲突处理",
      slug: "sync-conflict",
      description: "解决同步冲突时不要自动覆盖",
      body: "合并前先看冲突内容",
    });
    const result = await search(config, "同步");
    expect(result.hits.map((hit) => hit.name)).toContain("同步冲突处理");
  });
});
