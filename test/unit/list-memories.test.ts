/**
 * `dual_mem_list_memories`: list entries across the global library and active
 * domains with category, description, created and updated timestamps, and
 * source file, with filters, sorting, pagination and body inclusion.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function setup(settings: Record<string, unknown> = {}) {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-list-"));
  roots.push(root);
  const dataDir = join(root, "data");
  const { agentDir } = await seedUserConfig(root, { dataDir, ...settings });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir, cwd: root });
  return { root, dataDir, fake };
}

async function seedEntry(
  dataDir: string,
  domainDir: string,
  entry: {
    name: string;
    type: string;
    description: string;
    created: string;
    modified: string;
    body: string;
  },
): Promise<string> {
  const dir =
    domainDir === "global"
      ? join(dataDir, "global", "entries")
      : join(dataDir, "domains", domainDir, "entries");
  await mkdir(dir, { recursive: true });
  const slug =
    entry.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "entry";
  const file = join(dir, `${slug}.md`);
  await writeFile(
    file,
    `---\nname: ${entry.name}\ndescription: ${entry.description}\ntype: ${entry.type}\ncreated: ${entry.created}\nmodified: ${entry.modified}\n---\n\n${entry.body}\n`,
    "utf8",
  );
  return file;
}

function textOf(result: { content: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content.map((item) => item.text ?? "").join("\n") ?? "";
}

async function seedThreeEntries(dataDir: string) {
  const globalFile = await seedEntry(dataDir, "global", {
    name: "use pnpm",
    type: "preference",
    description: "Use pnpm everywhere",
    created: "2026-01-02T03:04:00.000Z",
    modified: "2026-02-03T04:05:00.000Z",
    body: "Run pnpm install in every repo.",
  });
  await seedEntry(dataDir, "self/local", {
    name: "uses vitest",
    type: "architecture",
    description: "Vitest runs the tests",
    created: "2026-03-04T05:06:00.000Z",
    modified: "2026-03-05T06:07:00.000Z",
    body: "Tests live under test/.",
  });
  await seedEntry(dataDir, "shared/pi-plugin", {
    name: "prefix names",
    type: "convention",
    description: "Prefix external names with the plugin name",
    created: "2026-04-05T06:07:00.000Z",
    modified: "2026-04-06T07:08:00.000Z",
    body: "Avoid generic names.",
  });
  return { globalFile };
}

function defaultSettings(projectKey: string) {
  return {
    project: { key: projectKey },
    domains: {
      definitions: { "pi-plugin": "Building pi extensions" },
      defaults: ["pi-plugin"],
    },
  };
}

describe("dual_mem_list_memories", () => {
  it("lists entries in global → shared → self order with compact lines", async () => {
    const { root, dataDir, fake } = await setup(defaultSettings("local"));
    await seedThreeEntries(dataDir);

    const tool = fake.tools.get("dual_mem_list_memories");
    expect(tool?.renderShell).toBe("self");
    const result = await tool?.execute(
      "list-1",
      {},
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("<dual-mem-memory ");
    expect(text).toContain("</dual-mem-memory>");
    expect(text.indexOf("## global")).toBeLessThan(text.indexOf("## domains/shared"));
    expect(text.indexOf("## domains/shared")).toBeLessThan(text.indexOf("### pi-plugin"));
    expect(text.indexOf("### pi-plugin")).toBeLessThan(text.indexOf("## domains/self"));
    expect(text).toContain("## global — 1 entry");
    expect(text).toMatch(/## global — 1 entry · index [\d,]+ \/ 12,000 characters \(0%\)/);
    expect(text).toContain("### pi-plugin — 1 entry");
    expect(text).toContain("## domains/self — 1 entry");
    expect(text).toContain(
      "- [preference] use pnpm [capture] — Use pnpm everywhere · created 2026-01-02 03:04 · updated 2026-02-03 04:05 · file global/entries/use-pnpm.md",
    );
    expect(text).toContain(
      "- [architecture] uses vitest [capture] — Vitest runs the tests · created 2026-03-04 05:06 · updated 2026-03-05 06:07 · file domains/self/local/entries/uses-vitest.md",
    );
    expect(text).toContain(
      "- [convention] prefix names [capture] — Prefix external names with the plugin name · created 2026-04-05 06:07 · updated 2026-04-06 07:08 · file domains/shared/pi-plugin/entries/prefix-names.md",
    );
    expect(text).not.toContain("<entry");

    const details = result?.details as {
      ok: boolean;
      filters: {
        sort: string;
        limit: number;
        offset: number;
        includeBody: boolean;
      };
      libraries: Array<{
        location: string;
        path: string;
        totalEntries: number;
        matchedEntries: number;
        invalidFiles: unknown[];
        entries: Array<{
          location: string;
          name: string;
          type: string;
          description: string;
          createdAt?: string;
          modifiedAt?: string;
          file: string;
        }>;
      }>;
    };
    expect(details.ok).toBe(true);
    expect(details.filters).toMatchObject({
      sort: "default",
      limit: 50,
      offset: 0,
      includeBody: false,
    });
    expect(details.libraries.map((library) => library.location)).toEqual([
      "profile",
      "global",
      "pi-plugin",
      "self",
    ]);
    expect(details.libraries.find((library) => library.location === "global")).toMatchObject({
      totalEntries: 1,
      matchedEntries: 1,
      invalidFiles: [],
    });
    expect(details.libraries.find((library) => library.location === "global")?.entries[0]).toEqual({
      location: "global",
      name: "use pnpm",
      type: "preference",
      description: "Use pnpm everywhere",
      createdAt: "2026-01-02T03:04:00.000Z",
      modifiedAt: "2026-02-03T04:05:00.000Z",
      file: join(dataDir, "global", "entries", "use-pnpm.md"),
      provenance: "capture",
    });
  });

  it("renders the same compact listing in the collapsed card and full paths expanded", async () => {
    const { root, dataDir, fake } = await setup(defaultSettings("local"));
    const { globalFile } = await seedThreeEntries(dataDir);
    const tool = fake.tools.get("dual_mem_list_memories");
    const result = await tool?.execute(
      "list-card",
      { scope: "global" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
    const render = tool?.renderResult;
    if (render === undefined) throw new Error("dual_mem_list_memories has no renderResult");
    const collapsed = render(
      { content: [], details: result?.details } as never,
      { expanded: false, isPartial: false } as never,
      theme,
      { expanded: false, args: {} } as never,
    );
    const card = [...collapsed.render(120)].join("\n");
    expect(card).toContain("dual_mem_list_memories");
    expect(card).toContain("[global]");
    expect(card).toContain("## global — 1 entry");
    expect(card).toContain("- [preference] use pnpm [capture] — Use pnpm everywhere");
    expect(card).toContain("global/entries/use-pnpm.md");
    expect(card).not.toContain("uses vitest");
    expect(card).not.toContain(globalFile);

    const expanded = render(
      { content: [], details: result?.details } as never,
      { expanded: true, isPartial: false } as never,
      theme,
      { expanded: true, args: {} } as never,
    );
    const expandedCard = [...expanded.render(120)].join("\n");
    expect(expandedCard).toContain(`global: ${join(dataDir, "global", "entries")}`);
  });

  it("filters by scope, domain, category, multi-term query and shows match hints", async () => {
    const { root, dataDir, fake } = await setup(defaultSettings("local"));
    await seedThreeEntries(dataDir);
    const tool = fake.tools.get("dual_mem_list_memories");
    const run = async (params: Record<string, unknown>) => {
      const result = await tool?.execute(
        "list-filter",
        params,
        undefined,
        undefined,
        createFakeContext({ cwd: root }),
      );
      const details = result?.details as {
        libraries: Array<{ location: string; entries: Array<{ name: string }> }>;
      };
      return {
        text: textOf(result),
        locations: details.libraries.map((library) => library.location),
        names: details.libraries.flatMap((library) => library.entries.map((entry) => entry.name)),
      };
    };

    const globalOnly = await run({ scope: "global" });
    expect(globalOnly.locations).toEqual(["global"]);
    expect(globalOnly.names).toEqual(["use pnpm"]);

    const sharedOnly = await run({ scope: "domain", domain: "pi-plugin" });
    expect(sharedOnly.locations).toEqual(["pi-plugin"]);
    expect(sharedOnly.names).toEqual(["prefix names"]);
    expect(sharedOnly.text).toContain("## domains/shared");
    expect(sharedOnly.text).toContain("### pi-plugin — 1 entry");

    const conventionOnly = await run({ category: "convention" });
    expect(conventionOnly.locations).toEqual(["profile", "global", "pi-plugin", "self"]);
    expect(conventionOnly.names).toEqual(["prefix names"]);
    expect(conventionOnly.text).toContain("0 of 1 entry");
    expect(conventionOnly.text).toContain("(no matches)");

    const query = await run({ query: "VITEST" });
    expect(query.names).toEqual(["uses vitest"]);
    expect(query.text).toContain("1 of 1 entry");
    expect(query.text).toContain("0 of 1 entry");
    expect(query.text).toContain("(no matches)");
    expect(query.text).toContain("match name,description");

    const multiTerm = await run({ query: "uses test/" });
    expect(multiTerm.names).toEqual(["uses vitest"]);
    expect(multiTerm.text).toContain("match name,body");
    expect(multiTerm.text).toContain("Tests live under test/");

    const noMatch = await run({ query: "missingterm" });
    expect(noMatch.names).toEqual([]);

    const combined = await run({ category: "convention", query: "plugin" });
    expect(combined.names).toEqual(["prefix names"]);
    expect(combined.text).toContain('category="convention"');
    expect(combined.text).toContain('query="plugin"');
  });

  it("segments Chinese queries and ranks description matches by weighted terms", async () => {
    const { root, dataDir, fake } = await setup({ project: { key: "local" } });
    await seedEntry(dataDir, "global", {
      name: "memory rules",
      type: "decision",
      description: "记忆行为规则由插件注入",
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:00:00.000Z",
      body: "行为写入系统提示。",
    });
    await seedEntry(dataDir, "global", {
      name: "memory notes",
      type: "architecture",
      description: "记忆规则说明",
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:00:00.000Z",
      body: "普通说明。",
    });
    await seedEntry(dataDir, "global", {
      name: "tool cards",
      type: "architecture",
      description: "工具卡片说明",
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:00:00.000Z",
      body: "卡片使用英文。",
    });
    const tool = fake.tools.get("dual_mem_list_memories");
    const run = async (query: string) =>
      tool?.execute(
        "list-cn",
        { scope: "global", query },
        undefined,
        undefined,
        createFakeContext({ cwd: root }),
      );
    const result = await run("现在记忆规则由插件注入吗");
    const details = result?.details as {
      libraries: Array<{
        entries: Array<{ name: string; match?: { fields: string[] } }>;
      }>;
    };
    const entries = details.libraries[0]?.entries ?? [];
    expect(entries.map((entry) => entry.name)).toEqual(["memory rules", "memory notes"]);
    expect(entries[0]?.match?.fields).toEqual(["description"]);
    expect(textOf(result)).toContain("match description");

    const partial = await run("插件注");
    const partialDetails = partial?.details as {
      libraries: Array<{ entries: Array<{ name: string }> }>;
    };
    expect(partialDetails.libraries[0]?.entries.map((entry) => entry.name)).toEqual([
      "memory rules",
    ]);
  });
  it("reports matched of total when filters match nothing in every library", async () => {
    const { root, dataDir, fake } = await setup(defaultSettings("local"));
    await seedThreeEntries(dataDir);
    const tool = fake.tools.get("dual_mem_list_memories");
    const result = await tool?.execute(
      "list-no-match",
      { query: "no-such-text" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("0 of 1 entry");
    expect(text).toContain("(no matches)");
    expect(text).toContain("## profile — 0 entries");
    const details = result?.details as {
      libraries: Array<{
        location: string;
        totalEntries: number;
        matchedEntries: number;
        entries: unknown[];
      }>;
    };
    expect(
      details.libraries
        .filter((library) => library.location !== "profile")
        .every((library) => library.totalEntries === 1),
    ).toBe(true);
    expect(details.libraries.every((library) => library.matchedEntries === 0)).toBe(true);
    expect(details.libraries.every((library) => library.entries.length === 0)).toBe(true);
  });

  it("sorts by updated, created and name, with default order unchanged", async () => {
    const { root, dataDir, fake } = await setup({ project: { key: "local" } });
    await seedEntry(dataDir, "global", {
      name: "zeta",
      type: "preference",
      description: "zeta description",
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-04-01T00:00:00.000Z",
      body: "zeta body",
    });
    await seedEntry(dataDir, "global", {
      name: "alpha",
      type: "preference",
      description: "alpha description",
      created: "2026-02-01T00:00:00.000Z",
      modified: "2026-03-01T00:00:00.000Z",
      body: "alpha body",
    });
    const tool = fake.tools.get("dual_mem_list_memories");
    const names = async (sort?: string) => {
      const result = await tool?.execute(
        "list-sort",
        { scope: "global", ...(sort === undefined ? {} : { sort }) },
        undefined,
        undefined,
        createFakeContext({ cwd: root }),
      );
      const details = result?.details as {
        libraries: Array<{ entries: Array<{ name: string }> }>;
      };
      return details.libraries[0]?.entries.map((entry) => entry.name);
    };
    expect(await names()).toEqual(["zeta", "alpha"]);
    expect(await names("created")).toEqual(["alpha", "zeta"]);
    expect(await names("updated")).toEqual(["zeta", "alpha"]);
    expect(await names("name")).toEqual(["alpha", "zeta"]);
  });

  it("paginates with limit and offset and caps the default page at 50", async () => {
    const { root, dataDir, fake } = await setup({ project: { key: "local" } });
    await seedEntry(dataDir, "global", {
      name: "zeta",
      type: "preference",
      description: "zeta",
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-01-01T00:00:00.000Z",
      body: "zeta",
    });
    await seedEntry(dataDir, "global", {
      name: "alpha",
      type: "preference",
      description: "alpha",
      created: "2026-02-01T00:00:00.000Z",
      modified: "2026-02-01T00:00:00.000Z",
      body: "alpha",
    });
    const tool = fake.tools.get("dual_mem_list_memories");
    const page = await tool?.execute(
      "list-page",
      { scope: "global", limit: 1, offset: 0 },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const pageText = textOf(page);
    expect(pageText).toContain("## global — showing 1-1 of 2 entries");
    expect(pageText).toContain("… 1 more entry (offset 1)");
    const pageDetails = page?.details as {
      libraries: Array<{
        totalEntries: number;
        matchedEntries: number;
        entries: Array<{ name: string }>;
      }>;
    };
    expect(pageDetails.libraries[0]).toMatchObject({
      totalEntries: 2,
      matchedEntries: 2,
    });
    expect(pageDetails.libraries[0]?.entries.map((entry) => entry.name)).toEqual(["zeta"]);
    const next = await tool?.execute(
      "list-page-2",
      { scope: "global", limit: 1, offset: 1 },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(textOf(next)).toContain("## global — showing 2-2 of 2 entries");

    for (let index = 0; index < 51; index += 1) {
      await seedEntry(dataDir, "self/local", {
        name: `entry-${String(index).padStart(2, "0")}`,
        type: "gotcha",
        description: `entry ${index}`,
        created: "2026-01-01T00:00:00.000Z",
        modified: "2026-01-01T00:00:00.000Z",
        body: `body ${index}`,
      });
    }
    const capped = await tool?.execute(
      "list-cap",
      { scope: "domain", domain: "self" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(textOf(capped)).toContain("## domains/self — showing 1-50 of 51 entries");
    const cappedDetails = capped?.details as {
      filters: { limit: number };
      libraries: Array<{ entries: unknown[]; matchedEntries: number }>;
    };
    expect(cappedDetails.filters.limit).toBe(50);
    expect(cappedDetails.libraries[0]?.matchedEntries).toBe(51);
    expect(cappedDetails.libraries[0]?.entries).toHaveLength(50);
  });

  it("includes full bodies only when includeBody is set", async () => {
    const { root, dataDir, fake } = await setup(defaultSettings("local"));
    await seedThreeEntries(dataDir);
    const tool = fake.tools.get("dual_mem_list_memories");
    const without = await tool?.execute(
      "list-no-body",
      { scope: "domain", domain: "self" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(textOf(without)).not.toContain("body:");
    const withoutDetails = without?.details as {
      libraries: Array<{ entries: Array<{ body?: string }> }>;
    };
    expect(withoutDetails.libraries[0]?.entries[0]?.body).toBeUndefined();

    const withBody = await tool?.execute(
      "list-body",
      { scope: "domain", domain: "self", includeBody: true },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(withBody);
    expect(text).toContain("body:");
    expect(text).toContain("Tests live under test/.");
    const details = withBody?.details as {
      filters: { includeBody: boolean };
      libraries: Array<{ entries: Array<{ body?: string }> }>;
    };
    expect(details.filters.includeBody).toBe(true);
    expect(details.libraries[0]?.entries[0]?.body).toBe("Tests live under test/.");
  });

  it("reports invalid entry files in details and the compact listing", async () => {
    const { root, dataDir, fake } = await setup({ project: { key: "local" } });
    await seedEntry(dataDir, "global", {
      name: "use pnpm",
      type: "preference",
      description: "Use pnpm everywhere",
      created: "2026-01-02T03:04:00.000Z",
      modified: "2026-02-03T04:05:00.000Z",
      body: "Run pnpm install in every repo.",
    });
    const entriesDir = join(dataDir, "global", "entries");
    await mkdir(entriesDir, { recursive: true });
    const brokenFile = join(entriesDir, "broken.md");
    await writeFile(brokenFile, "not frontmatter\n", "utf8");
    const tool = fake.tools.get("dual_mem_list_memories");
    const result = await tool?.execute(
      "list-invalid",
      { scope: "global" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("## global — 1 entry, 1 invalid files");
    expect(text).toContain(
      '! invalid global/entries/broken.md: entry files must start with a "---" frontmatter block',
    );
    const details = result?.details as {
      libraries: Array<{
        invalid: number;
        invalidFiles: Array<{ file: string; reason: string }>;
      }>;
    };
    expect(details.libraries[0]?.invalid).toBe(1);
    expect(details.libraries[0]?.invalidFiles[0]).toEqual({
      file: brokenFile,
      reason: 'entry files must start with a "---" frontmatter block',
    });
  });

  it("rejects invalid parameter combinations with teaching errors", async () => {
    const { root, dataDir, fake } = await setup({ project: { key: "local" } });
    await seedThreeEntries(dataDir);
    const tool = fake.tools.get("dual_mem_list_memories");
    const run = (params: Record<string, unknown>) =>
      tool?.execute(
        "list-invalid-params",
        params,
        undefined,
        undefined,
        createFakeContext({ cwd: root }),
      );
    const cases: Array<[Record<string, unknown>, string]> = [
      [
        { scope: "global", domain: "pi-plugin" },
        'Pass scope: "domain" to use the domain parameter, or omit domain.',
      ],
      [
        { domain: "pi-plugin" },
        'Pass scope: "domain" to use the domain parameter, or omit domain.',
      ],
      [{ scope: "domain", domain: "   " }, "Domain name is empty."],
      [
        { category: "bogus" },
        'Invalid category "bogus". Use one of: preference, architecture, decision, convention, gotcha, workflow.',
      ],
      [{ query: "   " }, "Query cannot be empty; omit query to list every entry."],
      [
        { sort: "bogus" },
        'Invalid sort "bogus". Use one of: default, relevance, created, updated, name.',
      ],
      [{ limit: 0 }, "limit must be a positive integer."],
      [{ offset: -1 }, "offset must be a non-negative integer."],
    ];
    for (const [params, message] of cases) {
      const result = await run(params);
      expect(result?.isError).toBe(true);
      expect(textOf(result)).toContain(message);
    }

    const unknown = await run({ scope: "domain", domain: "no-such" });
    expect(unknown?.isError).toBe(true);
    expect(textOf(unknown)).toContain('Unknown domain "no-such"');
  });

  it("marks empty libraries as (empty) and renders domain badges in cards", async () => {
    const { root, fake } = await setup({ project: { key: "local" } });
    const tool = fake.tools.get("dual_mem_list_memories");
    const empty = await tool?.execute(
      "list-empty",
      {},
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(textOf(empty)).toContain("(empty)");
    expect(textOf(empty)).not.toContain("(no matches)");
    const details = empty?.details as { libraries: Array<{ entries: unknown[] }> };
    expect(details.libraries).toHaveLength(3);
    expect(details.libraries.every((library) => library.entries.length === 0)).toBe(true);

    const theme = { fg: (_color: string, text: string) => text } as unknown as Theme;
    const renderCall = tool?.renderCall;
    if (renderCall === undefined) throw new Error("dual_mem_list_memories has no renderCall");
    const omitted = renderCall({}, theme, { expanded: false } as never);
    expect([...omitted.render(120)].join("\n")).toContain("[all]");
    const self = renderCall({ scope: "domain" }, theme, { expanded: false } as never);
    expect([...self.render(120)].join("\n")).toContain("[domain:self]");
    const shared = renderCall(
      { scope: "domain", domain: "pi-plugin", category: "convention" },
      theme,
      { expanded: false } as never,
    );
    const sharedCard = [...shared.render(120)].join("\n");
    expect(sharedCard).toContain("[domain:pi-plugin]");
    expect(sharedCard).toContain("[convention]");
  });

  it("finds semantic-only matches and marks them as semantic", async () => {
    const script =
      "let input='';process.stdin.on('data', d => input += d).on('end', () => {const { texts } = JSON.parse(input);const vectors = texts.map((text) => [String(text).toLowerCase().includes('feline') || String(text).toLowerCase().includes('cat') ? 1 : 0, 0]);process.stdout.write(JSON.stringify(vectors));});";
    const { root, dataDir, fake } = await setup({
      ...defaultSettings("local"),
      semantic: { provider: { command: process.execPath, args: ["-e", script] } },
    });
    await seedEntry(dataDir, "global", {
      name: "cat-care",
      type: "preference",
      description: "cat care notes",
      created: "2026-01-02T03:04:00.000Z",
      modified: "2026-01-02T03:04:00.000Z",
      body: "Keep the cat indoors.",
    });
    await seedEntry(dataDir, "global", {
      name: "database-index",
      type: "architecture",
      description: "database index notes",
      created: "2026-01-03T03:04:00.000Z",
      modified: "2026-01-03T03:04:00.000Z",
      body: "Use an index for queries.",
    });
    const tool = fake.tools.get("dual_mem_list_memories");
    const result = await tool?.execute(
      "list-semantic-only",
      { scope: "global", query: "feline" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("cat-care");
    expect(text).not.toContain("database-index");
    expect(text).toContain("match semantic");
    const details = result?.details as {
      libraries: Array<{
        matchedEntries: number;
        entries: Array<{ name: string; match?: { semantic?: boolean } }>;
      }>;
    };
    expect(details.libraries[0]?.matchedEntries).toBe(1);
    expect(details.libraries[0]?.entries[0]?.match?.semantic).toBe(true);

    const lexicalAndSemantic = await tool?.execute(
      "list-semantic-both",
      { scope: "global", query: "cat" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(textOf(lexicalAndSemantic)).toContain("match name,description,body,semantic");
  });

  it("caches entry embeddings so the next query embeds only the query text", async () => {
    const logDir = await mkdtemp(join(tmpdir(), "pi-embed-log-"));
    roots.push(logDir);
    const logPath = join(logDir, "calls.jsonl");
    const script = `const fs=require('node:fs');let input='';process.stdin.on('data',d=>input+=d).on('end',()=>{const {texts}=JSON.parse(input);fs.appendFileSync(${JSON.stringify(logPath)},JSON.stringify(texts)+'\\n');process.stdout.write(JSON.stringify(texts.map(()=>[1,0])));});`;
    const { root, dataDir, fake } = await setup({
      ...defaultSettings("local"),
      semantic: { provider: { command: process.execPath, args: ["-e", script] } },
    });
    await seedEntry(dataDir, "global", {
      name: "cat-care",
      type: "preference",
      description: "cat care notes",
      created: "2026-01-02T03:04:00.000Z",
      modified: "2026-01-02T03:04:00.000Z",
      body: "Keep the cat indoors.",
    });
    const tool = fake.tools.get("dual_mem_list_memories");
    const ctx = createFakeContext({ cwd: root });
    await tool?.execute(
      "list-semantic-cache-1",
      { scope: "global", query: "feline" },
      undefined,
      undefined,
      ctx,
    );
    await tool?.execute(
      "list-semantic-cache-2",
      { scope: "global", query: "feline" },
      undefined,
      undefined,
      ctx,
    );
    const lines = (await readFile(logPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toHaveLength(2);
    expect(lines[1]).toEqual(["feline"]);
  });

  it("falls back to lexical results with a warning when the provider fails", async () => {
    const { root, dataDir, fake } = await setup({
      ...defaultSettings("local"),
      semantic: { provider: { command: "/definitely/not/a/real/semantic-provider" } },
    });
    await seedEntry(dataDir, "global", {
      name: "cat-care",
      type: "preference",
      description: "cat care notes",
      created: "2026-01-02T03:04:00.000Z",
      modified: "2026-01-02T03:04:00.000Z",
      body: "Keep the cat indoors.",
    });
    const tool = fake.tools.get("dual_mem_list_memories");
    const result = await tool?.execute(
      "list-semantic-fallback",
      { scope: "global", query: "cat" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("cat-care");
    expect(text).toContain("! Semantic search unavailable:");
    const details = result?.details as {
      warning?: string;
      libraries: Array<{ matchedEntries: number }>;
    };
    expect(details.warning).toContain("falling back to lexical search");
    expect(details.libraries[0]?.matchedEntries).toBe(1);
  });
});
