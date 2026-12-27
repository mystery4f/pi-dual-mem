/**
 * Filling user config defaults: existing values and unknown keys survive, and
 * every refusal leaves the file byte-for-byte unchanged.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCHEMA_URL } from "../../src/config.js";
import { fillConfigDefaults } from "../../src/config-writer.js";
import { displayMemoryPath } from "../../src/display-path.js";

let root: string;
let agentDir: string;
let configPath: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-dual-mem-config-fill-"));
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

describe("fillConfigDefaults", () => {
  it("creates the user file with every default and $schema first", async () => {
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.configPath).toBe(configPath);
    expect(result.value.backupPath).toBeUndefined();
    expect(result.value.addedKeys[0]).toBe("$schema");
    expect(result.value.addedKeys).toHaveLength(13);

    const config = await readConfig();
    expect(Object.keys(config)[0]).toBe("$schema");
    expect(config).toEqual({
      $schema: SCHEMA_URL,
      dataDir: displayMemoryPath(join(agentDir, "dual-mem")),
      limits: {
        index: 12000,
        injection: 30000,
        entryBody: 4000,
        description: 200,
      },
      domains: {
        definitions: {},
        detectors: {},
        defaults: [],
        active: [],
      },
      curate: {
        heuristics: true,
        maxPending: 5,
      },
      pending: {
        expireDays: 7,
      },
      capture: {
        assistant: false,
        thinking: false,
        window: 120,
        toolCalls: { enabled: false, paths: false, failures: false },
      },
      dream: {
        model: null,
        nightly: { enabled: false, at: "03:00" },
        sessionEnd: { enabled: false },
        dailyCallLimit: 10,
        candidateSummaryWindow: 120,
      },
      semantic: { provider: null },
      recall: {
        auto: { enabled: false, maxConfirmed: 0, maxPending: 2, maxChars: 1200 },
      },
      debug: { enabled: false },
      writePolicy: { global: "auto", domain: "auto", profile: "confirm" },
      project: { aliases: {} },
    });
  });

  it("fills missing nested fields inside existing groups without overwriting values", async () => {
    await writeConfig(
      `${JSON.stringify({ dream: { model: { provider: "test", id: "m" } } }, null, 2)}\n`,
    );
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.addedKeys).toContain("dream.nightly");
    expect(result.value.addedKeys).toContain("dream.sessionEnd");
    expect(result.value.addedKeys).toContain("dream.dailyCallLimit");
    expect(result.value.addedKeys).toContain("dream.candidateSummaryWindow");
    const config = await readConfig();
    expect(config.dream).toEqual({
      model: { provider: "test", id: "m" },
      nightly: { enabled: false, at: "03:00" },
      sessionEnd: { enabled: false },
      dailyCallLimit: 10,
      candidateSummaryWindow: 120,
    });
  });

  it("fills dataDir as a portable ~ path when no dataDir is configured", async () => {
    const home = await mkdtemp(join(tmpdir(), "pi-dual-mem-home-"));
    const nestedConfig = join(home, ".pi", "agent", "pi-dual-mem.json");
    try {
      const result = await fillConfigDefaults({ configPath: nestedConfig, home });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const config = JSON.parse(await readFile(nestedConfig, "utf8")) as Record<string, unknown>;
      expect(config.dataDir).toBe("~/.pi/agent/dual-mem");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("keeps existing values, unknown keys and a custom $schema, and writes one backup", async () => {
    const original = `${JSON.stringify(
      {
        $schema: "https://example.test/schema.json",
        dataDir: "/custom/data",
        limits: { index: 500 },
        writePolicy: { global: "confirm" },
        customKey: { keep: true },
      },
      null,
      2,
    )}\n`;
    await writeConfig(original);
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.backupPath).toBe(`${configPath}.bak`);
    expect(await readFile(`${configPath}.bak`, "utf8")).toBe(original);
    expect(result.value.addedKeys).toContain("domains");
    expect(result.value.addedKeys).toContain("dream");
    expect(result.value.addedKeys).not.toContain("$schema");
    expect(result.value.addedKeys).not.toContain("dataDir");
    expect(result.value.addedKeys).not.toContain("limits.index");
    expect(result.value.addedKeys).not.toContain("writePolicy");

    const config = await readConfig();
    expect(Object.keys(config)[0]).toBe("$schema");
    expect(config.$schema).toBe("https://example.test/schema.json");
    expect(config.dataDir).toBe("/custom/data");
    expect(config.limits).toEqual({
      index: 500,
      injection: 30000,
      entryBody: 4000,
      description: 200,
    });
    expect(config.writePolicy).toEqual({ global: "confirm", domain: "auto", profile: "confirm" });
    expect(config.customKey).toEqual({ keep: true });
    expect((config.domains as Record<string, unknown>).definitions).toEqual({});
    expect((config.dream as Record<string, unknown>).nightly).toEqual({
      enabled: false,
      at: "03:00",
    });
  });

  it("adds $schema first when it was missing", async () => {
    const original = `${JSON.stringify({ dataDir: "/data" }, null, 2)}\n`;
    await writeConfig(original);
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.addedKeys).toContain("$schema");
    const config = await readConfig();
    expect(Object.keys(config)[0]).toBe("$schema");
    expect(config.$schema).toBe(SCHEMA_URL);
    expect(await readFile(`${configPath}.bak`, "utf8")).toBe(original);
  });

  it("does nothing when the file already has every default key", async () => {
    await fillConfigDefaults({ configPath });
    const before = await readFile(configPath, "utf8");
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.addedKeys).toEqual([]);
    expect(result.value.backupPath).toBeUndefined();
    expect(await readFile(configPath, "utf8")).toBe(before);
  });

  it("refuses a config file that is not JSON and leaves it untouched", async () => {
    await writeConfig("not json");
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(await readFile(configPath, "utf8")).toBe("not json");
    expect(await exists(`${configPath}.bak`)).toBe(false);
  });

  it("refuses a config file that is a JSON array", async () => {
    await writeConfig("[]");
    const result = await fillConfigDefaults({ configPath });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("E_MEMORY_UNAVAILABLE");
    expect(await readFile(configPath, "utf8")).toBe("[]");
    expect(await exists(`${configPath}.bak`)).toBe(false);
  });
});
