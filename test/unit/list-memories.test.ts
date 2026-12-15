/**
 * `dual_mem_list_memories`: list every entry across the global library and
 * active domains with category, description, created and updated timestamps,
 * and file path.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

describe("dual_mem_list_memories", () => {
  it("lists entries from global, self and active domains with timestamps", async () => {
    const { root, dataDir, fake } = await setup({
      projectKey: "local",
      domainDefinitions: { "pi-plugin": "Building pi extensions" },
      defaultDomains: ["pi-plugin"],
    });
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

  it("marks empty libraries as (empty)", async () => {
    const { root, fake } = await setup({ projectKey: "local" });
    const tool = fake.tools.get("dual_mem_list_memories");
    const result = await tool?.execute(
      "list-2",
      {},
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("Global memory");
    expect(text).toContain("(empty)");
    const details = result?.details as { libraries: Array<{ entries: unknown[] }> };
    expect(details.libraries).toHaveLength(2);
    expect(details.libraries.every((library) => library.entries.length === 0)).toBe(true);
  });
});
