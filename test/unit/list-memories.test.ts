/**
 * `dual_mem_list_memories`: list entries across the global library and active
 * domains with category, description, created and updated timestamps, and
 * source file, with scope, domain, category and text filters.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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

describe("dual_mem_list_memories", () => {
  it("lists entries from global, self and active domains with timestamps", async () => {
    const { root, dataDir, fake } = await setup({
      projectKey: "local",
      domainDefinitions: { "pi-plugin": "Building pi extensions" },
      defaultDomains: ["pi-plugin"],
    });
    const { globalFile } = await seedThreeEntries(dataDir);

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
    expect(text).toContain("Global memory");
    expect(text).toContain("This project (self domain)");
    expect(text).toContain("Domain pi-plugin");
    expect(text).toContain(
      "- [preference] use pnpm — Use pnpm everywhere (created 2026-01-02 03:04 · updated 2026-02-03 04:05)",
    );
    expect(text).toContain(
      "- [architecture] uses vitest — Vitest runs the tests (created 2026-03-04 05:06 · updated 2026-03-05 06:07)",
    );
    expect(text).toContain(
      "- [convention] prefix names — Prefix external names with the plugin name (created 2026-04-05 06:07 · updated 2026-04-06 07:08)",
    );

    const details = result?.details as {
      ok: boolean;
      libraries: Array<{
        location: string;
        path: string;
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
    expect(details.libraries.map((library) => library.location)).toEqual([
      "global",
      "self",
      "pi-plugin",
    ]);
    expect(details.libraries[0]?.entries[0]).toEqual({
      location: "global",
      name: "use pnpm",
      type: "preference",
      description: "Use pnpm everywhere",
      createdAt: "2026-01-02T03:04:00.000Z",
      modifiedAt: "2026-02-03T04:05:00.000Z",
      file: globalFile,
    });
  });

  it("renders entries directly in the collapsed card with file paths", async () => {
    const { root, dataDir, fake } = await setup({
      projectKey: "local",
      domainDefinitions: { "pi-plugin": "Building pi extensions" },
      defaultDomains: ["pi-plugin"],
    });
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
    const component = render(
      { content: [], details: result?.details } as never,
      { expanded: false, isPartial: false } as never,
      theme,
      { expanded: false, args: {} } as never,
    );
    const card = [...component.render(120)].join("\n");
    expect(card).toContain("dual_mem_list_memories");
    expect(card).toContain("[global]");
    expect(card).toContain("- [preference] use pnpm — Use pnpm everywhere");
    expect(card).toContain("created 2026-01-02 03:04 · updated 2026-02-03 04:05");
    expect(card).toContain(`file: ${globalFile}`);
    expect(card).not.toContain("uses vitest");
  });

  it("filters by scope, domain, category and query", async () => {
    const { root, dataDir, fake } = await setup({
      projectKey: "local",
      domainDefinitions: { "pi-plugin": "Building pi extensions" },
      defaultDomains: ["pi-plugin"],
    });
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

    const conventionOnly = await run({ category: "convention" });
    expect(conventionOnly.names).toEqual(["prefix names"]);

    const query = await run({ query: "VITEST" });
    expect(query.names).toEqual(["uses vitest"]);
    expect(query.text).toContain("1 of 1 entry");
    expect(query.text).toContain("0 of 1 entry");
    expect(query.text).toContain("(no matches)");

    const combined = await run({ category: "convention", query: "plugin" });
    expect(combined.names).toEqual(["prefix names"]);
  });

  it("reports matched of total when filters match nothing", async () => {
    const { root, dataDir, fake } = await setup({
      projectKey: "local",
      domainDefinitions: { "pi-plugin": "Building pi extensions" },
      defaultDomains: ["pi-plugin"],
    });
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
    expect(text).not.toContain("(empty)");
    const details = result?.details as {
      libraries: Array<{ totalEntries: number; entries: unknown[] }>;
    };
    expect(details.libraries.every((library) => library.totalEntries === 1)).toBe(true);
    expect(details.libraries.every((library) => library.entries.length === 0)).toBe(true);
  });

  it("rejects an unknown domain and marks empty libraries as (empty)", async () => {
    const { root, fake } = await setup({ projectKey: "local" });
    const tool = fake.tools.get("dual_mem_list_memories");
    const unknown = await tool?.execute(
      "list-unknown",
      { scope: "domain", domain: "no-such" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(unknown?.isError).toBe(true);
    expect(textOf(unknown)).toContain('Unknown domain "no-such"');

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
    expect(details.libraries).toHaveLength(2);
    expect(details.libraries.every((library) => library.entries.length === 0)).toBe(true);
  });
});
