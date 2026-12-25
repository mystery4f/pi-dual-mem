/**
 * Domain maintenance contract: `dual_mem_create_domain` and
 * `dual_mem_list_domains` writing and reading the plugin's own user config
 * file. The writer must never damage neighbouring keys, so each refusal is
 * checked against the exact bytes on disk.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_URL } from "../../src/config.js";
import { addDomainDefinition } from "../../src/config-writer.js";
import piDualMemExtension from "../../src/index.js";
import { seedUserConfig } from "../support/config.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

function textOf(result: { content: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content.map((item) => item.text ?? "").join("\n") ?? "";
}

let root: string;
let agentDir: string;
let configPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-domain-tool-"));
  agentDir = join(root, "agent");
  await mkdir(agentDir, { recursive: true });
  configPath = join(agentDir, "pi-dual-mem.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function readConfig(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("addDomainDefinition", () => {
  it("creates the config file with one definition when none exists", async () => {
    const result = await addDomainDefinition({
      name: "pi-plugin",
      description: "Building pi extensions",
      configPath,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.configPath).toBe(configPath);
    expect(result.value.backupPath).toBeUndefined();
    expect(await readConfig()).toEqual({
      $schema: SCHEMA_URL,
      domains: { definitions: { "pi-plugin": "Building pi extensions" } },
    });
  });

  it("keeps neighbouring keys and writes a backup of the old file", async () => {
    const original = `${JSON.stringify(
      { $schema: SCHEMA_URL, dataDir: "/data", writePolicy: { global: "confirm" } },
      null,
      2,
    )}\n`;
    await writeFile(configPath, original, "utf8");
    const result = await addDomainDefinition({
      name: "pi-plugin",
      description: "Building pi extensions",
      configPath,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.backupPath).toBe(`${configPath}.bak`);
    expect(await readFile(`${configPath}.bak`, "utf8")).toBe(original);
    expect(await readConfig()).toEqual({
      $schema: SCHEMA_URL,
      dataDir: "/data",
      writePolicy: { global: "confirm" },
      domains: { definitions: { "pi-plugin": "Building pi extensions" } },
    });
  });

  it("refuses an invalid name and leaves the file untouched", async () => {
    await writeFile(configPath, "{}\n", "utf8");
    for (const name of ["Pi-Plugin", "1plugin", "with space", "-leading"]) {
      const result = await addDomainDefinition({ name, description: "x", configPath });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("E_INVALID");
    }
    expect(await readFile(configPath, "utf8")).toBe("{}\n");
  });

  it("refuses a reserved name", async () => {
    for (const name of ["self", "global"]) {
      const result = await addDomainDefinition({ name, description: "x", configPath });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain("reserved");
    }
  });

  it("refuses an empty description", async () => {
    const result = await addDomainDefinition({
      name: "pi-plugin",
      description: "   ",
      configPath,
    });
    expect(result.ok).toBe(false);
  });

  it("refuses an already-defined domain and leaves the file untouched", async () => {
    const original = `${JSON.stringify({ domains: { definitions: { "pi-plugin": "old" } } }, null, 2)}\n`;
    await writeFile(configPath, original, "utf8");
    const result = await addDomainDefinition({
      name: "pi-plugin",
      description: "new",
      configPath,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("already defined");
    expect(await readFile(configPath, "utf8")).toBe(original);
  });

  it("refuses a config file that is not a JSON object", async () => {
    await writeFile(configPath, "not json", "utf8");
    const result = await addDomainDefinition({ name: "pi-plugin", description: "x", configPath });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(await readFile(configPath, "utf8")).toBe("not json");
    expect(await exists(`${configPath}.bak`)).toBe(false);
  });

  it("refuses a domainDefinitions key that is not an object", async () => {
    await writeFile(configPath, `${JSON.stringify({ domains: { definitions: [] } })}\n`, "utf8");
    const result = await addDomainDefinition({ name: "pi-plugin", description: "x", configPath });
    expect(result.ok).toBe(false);
  });
});

async function setup(settings: Record<string, unknown> = {}) {
  const dataDir = join(root, "data");
  const seeded = await seedUserConfig(root, { dataDir, ...settings });
  const fake = createFakePi();
  piDualMemExtension(fake.api, { agentDir: seeded.agentDir, cwd: root });
  return { dataDir, fake, configPath: seeded.configPath };
}

describe("dual_mem_create_domain", () => {
  it("writes the definition to the user config file", async () => {
    const { fake, configPath: seededPath } = await setup();
    const tool = fake.tools.get("dual_mem_create_domain");
    const result = await tool?.execute(
      "create-1",
      { name: "pi-plugin", description: "Building pi extensions" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeUndefined();
    expect(JSON.parse(await readFile(seededPath, "utf8"))).toEqual({
      $schema: SCHEMA_URL,
      dataDir: join(root, "data"),
      domains: { definitions: { "pi-plugin": "Building pi extensions" } },
    });
    const details = result?.details as { ok: boolean; entriesDir: string };
    expect(details.entriesDir).toBe(
      join(root, "data", "domains", "shared", "pi-plugin", "entries"),
    );
  });

  it("reports a refusal as a tool error", async () => {
    const { fake } = await setup({ domains: { definitions: { "pi-plugin": "already" } } });
    const tool = fake.tools.get("dual_mem_create_domain");
    const result = await tool?.execute(
      "create-2",
      { name: "pi-plugin", description: "again" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result?.content)).toContain("already defined");
  });
});
describe("dual_mem_update_domain", () => {
  it("updates a user-defined description and keeps a backup", async () => {
    const { fake, configPath: seededPath } = await setup({
      domains: { definitions: { rust: "Rust services" } },
    });
    const original = await readFile(seededPath, "utf8");
    const tool = fake.tools.get("dual_mem_update_domain");
    const result = await tool?.execute(
      "update-1",
      { name: "rust", description: "Rust services and tooling" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeUndefined();
    const config = JSON.parse(await readFile(seededPath, "utf8")) as {
      domains: { definitions: Record<string, string> };
    };
    expect(config.domains.definitions.rust).toBe("Rust services and tooling");
    expect(await readFile(`${seededPath}.bak`, "utf8")).toBe(original);
    expect(textOf(result)).toContain('Updated domain "rust"');
  });

  it("overrides a built-in description with a user definition", async () => {
    const { fake, configPath: seededPath } = await setup();
    const tool = fake.tools.get("dual_mem_update_domain");
    const result = await tool?.execute(
      "update-2",
      { name: "pi-plugin", description: "Pi extension work" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeUndefined();
    const config = JSON.parse(await readFile(seededPath, "utf8")) as {
      domains: { definitions: Record<string, string> };
    };
    expect(config.domains.definitions["pi-plugin"]).toBe("Pi extension work");
  });

  it("refuses an unknown domain", async () => {
    const { fake } = await setup();
    const tool = fake.tools.get("dual_mem_update_domain");
    const result = await tool?.execute(
      "update-3",
      { name: "ghost", description: "Nothing here" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBe(true);
    expect(JSON.stringify(result?.content)).toContain("not defined");
  });
});

describe("dual_mem_list_domains", () => {
  it("lists defined domains, activation and entry counts", async () => {
    const { dataDir, fake } = await setup({
      domains: {
        definitions: { "pi-plugin": "Building pi extensions", rust: "Rust services" },
        defaults: ["pi-plugin"],
      },
    });
    const entriesDir = join(dataDir, "domains", "shared", "pi-plugin", "entries");
    await mkdir(entriesDir, { recursive: true });
    await writeFile(
      join(entriesDir, "one.md"),
      "---\nname: one\ntype: gotcha\ncreated: 2026-01-01T00:00:00.000Z\n---\n\nbody\n",
      "utf8",
    );
    const tool = fake.tools.get("dual_mem_list_domains");
    const result = await tool?.execute(
      "list-1",
      {},
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("active   pi-plugin [built-in] — Building pi extensions (1 entries)");
    expect(text).toContain("inactive rust — Rust services (0 entries)");
    expect(text).toContain("index 0 / 12,000 characters (0%)");
    expect(text).toContain("activated in this project: pi-plugin");
  });

  it("lists the built-in domain definitions on a fresh project", async () => {
    const { fake } = await setup();
    const tool = fake.tools.get("dual_mem_list_domains");
    const result = await tool?.execute(
      "list-2",
      {},
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    const text = textOf(result);
    expect(text).toContain("domains defined: 4");
    expect(text).toContain(
      "inactive git [built-in] — Git workflows and repository conventions: branching, merging and conflict resolution, commit and PR hygiene, release practices, and dirty-worktree handling. (0 entries)",
    );
    expect(text).toContain(
      "inactive java [built-in] — Java code conventions, build tools, testing and runtime pitfalls in Java projects. (0 entries)",
    );
    expect(text).toContain(
      "inactive pi-plugin [built-in] — Pi extension and plugin development and runtime behavior: extension API, tool/command/prompt-section registration, card and panel rendering, settings and env keys, package layout, and startup or load failures (extension load/parse errors, conflict markers in a locally installed plugin checkout). Never facts about one specific plugin's product behavior or project-specific paths. (0 entries)",
    );
    expect(text).toContain(
      "inactive typescript [built-in] — TypeScript code conventions, type-system patterns, and build and test tooling pitfalls in TypeScript projects. (0 entries)",
    );
    expect(text).toContain("activated in this project: (none)");
  });
});
