/**
 * Opt-in recall configuration: defaults, bounded ranges, strict schema shape and
 * the user-config-only rule that ignores project-level recall settings.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { defaultUserConfig, loadConfig } from "../../src/config.js";
import { fillConfigDefaults } from "../../src/config-writer.js";
import { seedProjectConfig, seedUserConfig } from "../support/config.js";

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  roots.length = 0;
});

async function rootDir(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "pi-dual-mem-recall-config-"));
  roots.push(root);
  return root;
}

describe("recall configuration", () => {
  it("defaults to disabled with the documented limits", () => {
    const defaults = defaultUserConfig("/tmp/agent");
    expect((defaults.recall as { auto: unknown }).auto).toEqual({
      enabled: false,
      maxConfirmed: 3,
      maxPending: 2,
      maxChars: 1200,
    });
  });

  it("accepts boundary values and resolves them into config.recall.auto", async () => {
    const root = await rootDir();
    const { agentDir } = await seedUserConfig(root, {
      dataDir: join(root, "data"),
      recall: { auto: { enabled: true, maxConfirmed: 0, maxPending: 10, maxChars: 4000 } },
    });
    const config = loadConfig({ agentDir, cwd: root, readOnly: true });
    expect(config.recall.auto).toEqual({
      enabled: true,
      maxConfirmed: 0,
      maxPending: 10,
      maxChars: 4000,
    });
    expect(config.warnings).toEqual([]);
  });

  it("rejects out-of-range and wrong-type values with warnings and safe fallbacks", async () => {
    const cases: Array<
      [
        Record<string, unknown>,
        Partial<{ maxConfirmed: number; maxPending: number; maxChars: number }>,
      ]
    > = [
      [{ maxConfirmed: 11 }, { maxConfirmed: 3 }],
      [{ maxConfirmed: -1 }, { maxConfirmed: 3 }],
      [{ maxConfirmed: 1.5 }, { maxConfirmed: 3 }],
      [{ maxPending: 11 }, { maxPending: 2 }],
      [{ maxChars: 199 }, { maxChars: 1200 }],
      [{ maxChars: 4001 }, { maxChars: 1200 }],
      [{ maxChars: "1200" }, { maxChars: 1200 }],
      [{ enabled: "yes" }, {}],
    ];
    for (const [auto, expected] of cases) {
      const root = await rootDir();
      const { agentDir } = await seedUserConfig(root, {
        dataDir: join(root, "data"),
        recall: { auto },
      });
      const config = loadConfig({ agentDir, cwd: root, readOnly: true });
      expect(config.warnings.length).toBeGreaterThan(0);
      for (const [key, value] of Object.entries(expected)) {
        expect(config.recall.auto[key as keyof typeof config.recall.auto]).toBe(value);
      }
      expect(config.recall.auto.enabled).toBe(false);
    }
  });

  it("ignores unknown keys at resolution and rejects them in the schema", async () => {
    const root = await rootDir();
    const { agentDir } = await seedUserConfig(root, {
      dataDir: join(root, "data"),
      recall: { auto: { enabled: true, extra: 1 } },
    });
    const config = loadConfig({ agentDir, cwd: root, readOnly: true });
    expect(config.recall.auto.enabled).toBe(true);
  });

  it("ignores project-level recall settings and warns", async () => {
    const root = await rootDir();
    const { agentDir } = await seedUserConfig(root, { dataDir: join(root, "data") });
    await seedProjectConfig(root, {
      recall: { auto: { enabled: true, maxChars: 4000 } },
      domains: { active: ["pi-plugin"] },
    });
    const config = loadConfig({ agentDir, cwd: root, readOnly: true });
    expect(config.recall.auto).toEqual({
      enabled: false,
      maxConfirmed: 3,
      maxPending: 2,
      maxChars: 1200,
    });
    expect(config.warnings.some((warning) => warning.includes("recall"))).toBe(true);
  });

  it("matches the strict schema shape and fills missing defaults", async () => {
    const root = await rootDir();
    const schema = JSON.parse(
      await readFile(join(import.meta.dirname, "..", "..", "pi-dual-mem.schema.json"), "utf8"),
    ) as {
      properties: {
        recall: {
          additionalProperties: boolean;
          properties: {
            auto: {
              additionalProperties: boolean;
              properties: Record<
                string,
                { minimum?: number; maximum?: number; default?: unknown; type?: string }
              >;
            };
          };
        };
      };
    };
    expect(schema.properties.recall.additionalProperties).toBe(false);
    expect(schema.properties.recall.properties.auto.additionalProperties).toBe(false);
    expect(schema.properties.recall.properties.auto.properties.enabled?.default).toBe(false);
    expect(schema.properties.recall.properties.auto.properties.maxConfirmed).toMatchObject({
      type: "integer",
      minimum: 0,
      maximum: 10,
      default: 3,
    });
    expect(schema.properties.recall.properties.auto.properties.maxPending).toMatchObject({
      type: "integer",
      minimum: 0,
      maximum: 10,
      default: 2,
    });
    expect(schema.properties.recall.properties.auto.properties.maxChars).toMatchObject({
      type: "integer",
      minimum: 200,
      maximum: 4000,
      default: 1200,
    });

    const { configPath } = await seedUserConfig(root, { dataDir: join(root, "data") });
    const filled = await fillConfigDefaults({ configPath });
    expect(filled.ok).toBe(true);
    if (!filled.ok) return;
    expect(filled.value.addedKeys).toContain("recall");
    const written = JSON.parse(await readFile(configPath, "utf8")) as {
      recall: typeof filled.value;
    };
    expect(written.recall).toEqual({
      auto: { enabled: false, maxConfirmed: 3, maxPending: 2, maxChars: 1200 },
    });
  });
});
