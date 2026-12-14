/**
 * Domain maintenance contract: `dual_mem_create_domain` and
 * `dual_mem_list_domains` writing and reading the user settings file. The
 * writer must never damage neighbouring settings, so each refusal is checked
 * against the exact bytes on disk.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import piDualMemExtension from "../../src/index.js";
import { addDomainDefinition } from "../../src/settings-writer.js";
import { createFakeContext, createFakePi } from "../support/fake-pi.js";

function textOf(result: { content: Array<{ type: string; text?: string }> } | undefined): string {
  return result?.content.map((item) => item.text ?? "").join("\n") ?? "";
}

let root: string;
let settingsPath: string;
let previousAgentDir: string | undefined;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-domain-tool-"));
  settingsPath = join(root, "settings.json");
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
});

afterEach(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  await rm(root, { recursive: true, force: true });
});

async function readSettings(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("addDomainDefinition", () => {
  it("creates the settings file with one definition when none exists", async () => {
    const result = await addDomainDefinition({
      name: "pi-plugin",
      description: "Building pi extensions",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.settingsPath).toBe(settingsPath);
    expect(result.value.backupPath).toBeUndefined();
    expect(await readSettings()).toEqual({
      "pi-dual-mem": { domainDefinitions: { "pi-plugin": "Building pi extensions" } },
    });
  });

  it("keeps neighbouring settings and writes a backup of the old file", async () => {
    const original = `${JSON.stringify(
      { theme: "dark", "pi-dual-mem": { dataDir: "/data", writePolicy: { global: "confirm" } } },
      null,
      2,
    )}\n`;
    await writeFile(settingsPath, original, "utf8");
    const result = await addDomainDefinition({
      name: "pi-plugin",
      description: "Building pi extensions",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.backupPath).toBe(`${settingsPath}.bak`);
    expect(await readFile(`${settingsPath}.bak`, "utf8")).toBe(original);
    expect(await readSettings()).toEqual({
      theme: "dark",
      "pi-dual-mem": {
        dataDir: "/data",
        writePolicy: { global: "confirm" },
        domainDefinitions: { "pi-plugin": "Building pi extensions" },
      },
    });
  });

  it("refuses an invalid name and leaves the file untouched", async () => {
    await writeFile(settingsPath, "{}\n", "utf8");
    for (const name of ["Pi-Plugin", "1plugin", "with space", "-leading"]) {
      const result = await addDomainDefinition({ name, description: "x" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.code).toBe("E_INVALID");
    }
    expect(await readFile(settingsPath, "utf8")).toBe("{}\n");
  });

  it("refuses a reserved name", async () => {
    for (const name of ["self", "global"]) {
      const result = await addDomainDefinition({ name, description: "x" });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain("reserved");
    }
  });

  it("refuses an empty description", async () => {
    const result = await addDomainDefinition({ name: "pi-plugin", description: "   " });
    expect(result.ok).toBe(false);
  });

  it("refuses an already-defined domain and leaves the file untouched", async () => {
    const original = `${JSON.stringify(
      { "pi-dual-mem": { domainDefinitions: { "pi-plugin": "old" } } },
      null,
      2,
    )}\n`;
    await writeFile(settingsPath, original, "utf8");
    const result = await addDomainDefinition({ name: "pi-plugin", description: "new" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("already defined");
    expect(await readFile(settingsPath, "utf8")).toBe(original);
  });

  it("refuses a settings file that is not a JSON object", async () => {
    await writeFile(settingsPath, "not json", "utf8");
    const result = await addDomainDefinition({ name: "pi-plugin", description: "x" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(await readFile(settingsPath, "utf8")).toBe("not json");
    expect(await exists(`${settingsPath}.bak`)).toBe(false);
  });

  it("refuses a pi-dual-mem key that is not an object", async () => {
    await writeFile(settingsPath, `${JSON.stringify({ "pi-dual-mem": [] })}\n`, "utf8");
    const result = await addDomainDefinition({ name: "pi-plugin", description: "x" });
    expect(result.ok).toBe(false);
  });
});

async function setup(settings: Record<string, unknown> = {}) {
  const dataDir = join(root, "data");
  const fake = createFakePi({ "pi-dual-mem": { dataDir, ...settings } });
  piDualMemExtension(fake.api);
  return { dataDir, fake };
}

describe("dual_mem_create_domain", () => {
  it("writes the definition to the user settings file", async () => {
    const { fake } = await setup();
    const tool = fake.tools.get("dual_mem_create_domain");
    const result = await tool?.execute(
      "create-1",
      { name: "pi-plugin", description: "Building pi extensions" },
      undefined,
      undefined,
      createFakeContext({ cwd: root }),
    );
    expect(result?.isError).toBeUndefined();
    expect(await readSettings()).toEqual({
      "pi-dual-mem": { domainDefinitions: { "pi-plugin": "Building pi extensions" } },
    });
    const details = result?.details as { ok: boolean; entriesDir: string };
    expect(details.entriesDir).toBe(
      join(root, "data", "domains", "shared", "pi-plugin", "entries"),
    );
  });

  it("reports a refusal as a tool error", async () => {
    await writeFile(
      settingsPath,
      `${JSON.stringify({ "pi-dual-mem": { domainDefinitions: { "pi-plugin": "already" } } })}\n`,
      "utf8",
    );
    const { fake } = await setup({ domainDefinitions: { "pi-plugin": "already" } });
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

describe("dual_mem_list_domains", () => {
  it("lists defined domains, activation and entry counts", async () => {
    const { dataDir, fake } = await setup({
      domainDefinitions: { "pi-plugin": "Building pi extensions", rust: "Rust services" },
      defaultDomains: ["pi-plugin"],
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
    expect(text).toContain("active   pi-plugin — Building pi extensions (1 entries)");
    expect(text).toContain("inactive rust — Rust services (0 entries)");
    expect(text).toContain("activated in this project: pi-plugin");
  });

  it("says when nothing is defined", async () => {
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
    expect(text).toContain("domains defined: 0");
    expect(text).toContain("dual_mem_create_domain");
  });
});
