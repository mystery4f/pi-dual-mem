/**
 * Config panel draft loading and saving: defaults stay in memory until an
 * explicit save, unknown keys survive, changed files get a `.bak`, and any
 * validation or parse failure leaves the original file untouched.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_URL } from "../../src/config.js";
import { loadConfigDraft, saveConfigDraft } from "../../src/config-writer.js";

let root: string;
let agentDir: string;
let configPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-config-draft-"));
  agentDir = join(root, "agent");
  configPath = join(agentDir, "pi-dual-mem.json");
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function writeConfig(raw: string): Promise<void> {
  await mkdir(agentDir, { recursive: true });
  await writeFile(configPath, raw, "utf8");
}

async function readConfig(): Promise<Record<string, unknown>> {
  return JSON.parse(await readFile(configPath, "utf8")) as Record<string, unknown>;
}

async function exists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

describe("loadConfigDraft", () => {
  it("shows every missing default when the file does not exist", async () => {
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    expect(Object.keys(loaded.value.document)[0]).toBe("$schema");
    expect(loaded.value.document.$schema).toBe(SCHEMA_URL);
    expect(loaded.value.document.limits).toEqual({
      index: 12000,
      injection: 30000,
      entryBody: 4000,
      description: 200,
    });
    expect(loaded.value.document.dream).toEqual({
      model: null,
      nightly: { enabled: false, at: "03:00" },
      sessionEnd: { enabled: false },
      dailyCallLimit: 10,
      candidateSummaryWindow: 120,
    });
    expect(await exists(configPath)).toBe(false);
  });

  it("keeps existing values, unknown keys and a custom $schema while adding defaults", async () => {
    await writeConfig(
      JSON.stringify({
        $schema: "https://example.com/custom-schema.json",
        customKey: "keep",
        limits: { index: 20000 },
        writePolicy: { global: "confirm" },
        project: { aliases: { demo: "other" } },
      }),
    );
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const document = loaded.value.document;
    expect(Object.keys(document)[0]).toBe("$schema");
    expect(document.$schema).toBe("https://example.com/custom-schema.json");
    expect(document.customKey).toBe("keep");
    expect(document.limits).toEqual({
      index: 20000,
      injection: 30000,
      entryBody: 4000,
      description: 200,
    });
    expect(document.writePolicy).toEqual({ global: "confirm", domain: "auto", profile: "confirm" });
    expect(document.project).toEqual({
      aliases: { demo: "other" },
    });
    expect(document.domains).toMatchObject({
      definitions: {},
      detectors: {},
      defaults: [],
      active: [],
    });
  });

  it("reports a parse error without modifying the file", async () => {
    const raw = "{ not json";
    await writeConfig(raw);
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(false);
    if (!loaded.ok) expect(loaded.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(await readFile(configPath, "utf8")).toBe(raw);
  });
});

describe("saveConfigDraft", () => {
  it("writes changed drafts atomically and backs up the previous file", async () => {
    const original = `${JSON.stringify(
      {
        customKey: "keep",
        limits: { index: 20000 },
        unknownNested: { a: 1 },
      },
      null,
      2,
    )}\n`;
    await writeConfig(original);
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const document = loaded.value.document;
    (document.limits as Record<string, unknown>).index = 15000;
    const saved = await saveConfigDraft({ configPath, document });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.changed).toBe(true);
    expect(saved.value.backupPath).toBe(`${configPath}.bak`);
    expect(await readFile(saved.value.backupPath ?? "", "utf8")).toBe(original);
    const config = await readConfig();
    expect(Object.keys(config)[0]).toBe("$schema");
    expect(config.$schema).toBe(SCHEMA_URL);
    expect(config.customKey).toBe("keep");
    expect(config.unknownNested).toEqual({ a: 1 });
    expect(config.limits).toEqual({
      index: 15000,
      injection: 30000,
      entryBody: 4000,
      description: 200,
    });
  });

  it("reports unchanged drafts without writing or creating a backup", async () => {
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const original = `${JSON.stringify(loaded.value.document, null, 2)}\n`;
    await writeConfig(original);
    const reloaded = await loadConfigDraft(configPath);
    expect(reloaded.ok).toBe(true);
    if (!reloaded.ok) return;
    const saved = await saveConfigDraft({ configPath, document: reloaded.value.document });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value).toEqual({ changed: false });
    expect(await readFile(configPath, "utf8")).toBe(original);
    expect(await exists(`${configPath}.bak`)).toBe(false);
  });

  it("creates a new config file without a backup when the file was missing", async () => {
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const saved = await saveConfigDraft({ configPath, document: loaded.value.document });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.value.changed).toBe(true);
    expect(saved.value.backupPath).toBeUndefined();
    expect(await exists(configPath)).toBe(true);
    expect(await exists(`${configPath}.bak`)).toBe(false);
    const config = await readConfig();
    expect(config.$schema).toBe(SCHEMA_URL);
  });

  it("refuses invalid drafts with resolver warnings and leaves the file unchanged", async () => {
    const original = `${JSON.stringify({ limits: { index: 12000 } }, null, 2)}\n`;
    await writeConfig(original);
    const loaded = await loadConfigDraft(configPath);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) return;
    const document = loaded.value.document;
    (document.limits as Record<string, unknown>).index = 0;
    const saved = await saveConfigDraft({ configPath, document });
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.code).toBe("E_INVALID");
    expect(saved.message).toContain("limits.index");
    expect(saved.message).toContain("Nothing was written.");
    expect(await readFile(configPath, "utf8")).toBe(original);
    expect(await exists(`${configPath}.bak`)).toBe(false);
  });

  it("refuses to overwrite a corrupted config file", async () => {
    const raw = "{ broken";
    await writeConfig(raw);
    const saved = await saveConfigDraft({
      configPath,
      document: { $schema: SCHEMA_URL },
    });
    expect(saved.ok).toBe(false);
    if (saved.ok) return;
    expect(saved.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(await readFile(configPath, "utf8")).toBe(raw);
    expect(await exists(`${configPath}.bak`)).toBe(false);
  });
});
