/**
 * The shipped JSON Schema is the single source for config defaults, runtime
 * validation, panel annotations and the config parser; these checks guard the
 * schema against drifting from the runtime defaults or losing editor metadata.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { isSettingCollection, validateSchemaDocument } from "@mystery4f/pi-settings";
import { describe, expect, it } from "vitest";
import { defaultUserConfig, resolveConfig } from "../../src/config.js";
import {
  buildDefaultUserConfig,
  configSchemaNode,
  dualMemJsonSchema,
  dualMemSettingsSchema,
} from "../../src/config-schema.js";

const schema = dualMemJsonSchema();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flattenDefaults(value: unknown, prefix: string, out: Map<string, unknown>): void {
  if (isPlainRecord(value) && Object.keys(value).length > 0) {
    for (const [key, child] of Object.entries(value)) {
      flattenDefaults(child, prefix === "" ? key : `${prefix}.${key}`, out);
    }
    return;
  }
  out.set(prefix, value);
}

describe("config schema parity", () => {
  it("lists exactly the top-level user config keys", () => {
    const expected = ["$schema", ...Object.keys(defaultUserConfig("/tmp/agent"))].sort();
    expect(Object.keys(schema.properties ?? {}).sort()).toEqual(expected);
  });

  it("accepts only the writePolicy keys the parser understands", () => {
    const writePolicy = schema.properties?.writePolicy;
    const keys = Object.keys(writePolicy?.properties ?? {}).sort();
    expect(keys).toEqual(["domain", "global", "profile", "project", "self"]);
    for (const key of keys) {
      const config = resolveConfig({ writePolicy: { [key]: "confirm" } });
      expect(config.warnings).toEqual([]);
      expect(
        key === "global"
          ? config.writePolicy.global
          : key === "profile"
            ? config.writePolicy.profile
            : config.writePolicy.domain,
      ).toBe("confirm");
    }
  });

  it("removes the old durable switch from the schema and keeps defaults", () => {
    const dream = schema.properties?.dream as {
      properties?: {
        durable?: unknown;
        candidateSummaryWindow?: { default?: unknown };
      };
    };
    expect(dream.properties?.durable).toBeUndefined();
    const capture = schema.properties?.capture as {
      properties?: {
        window?: { default?: unknown };
        toolCalls?: { properties?: Record<string, { default?: unknown } | undefined> };
      };
    };
    expect(capture.properties?.window?.default).toBe(120);
    expect(capture.properties?.toolCalls?.properties?.enabled?.default).toBe(false);
    expect(capture.properties?.toolCalls?.properties?.paths?.default).toBe(false);
    expect(capture.properties?.toolCalls?.properties?.failures?.default).toBe(false);
    expect(dream.properties?.candidateSummaryWindow?.default).toBe(120);
  });

  it("describes debug logging as off by default with an optional path", () => {
    const debug = schema.properties?.debug as {
      properties?: { enabled?: { default?: unknown }; path?: { type?: string } };
    };
    expect(debug.properties?.enabled?.default).toBe(false);
    expect(debug.properties?.path?.type).toBe("string");
  });

  it("builds defaultUserConfig from schema defaults with the dataDir override only", () => {
    const agentDir = "/tmp/agent";
    const home = "/tmp/home";
    const defaults = defaultUserConfig(agentDir, home);
    expect(defaults).toEqual(buildDefaultUserConfig(agentDir, home));
    expect(Object.keys(defaults)[0]).toBe("dataDir");
    const flattened = new Map<string, unknown>();
    flattenDefaults(defaults, "", flattened);
    expect([...flattened.keys()].sort()).toEqual([
      "capture.assistant",
      "capture.thinking",
      "capture.toolCalls.enabled",
      "capture.toolCalls.failures",
      "capture.toolCalls.paths",
      "capture.window",
      "curate.heuristics",
      "curate.maxPending",
      "dataDir",
      "debug.enabled",
      "domains.active",
      "domains.defaults",
      "domains.definitions",
      "domains.detectors",
      "dream.candidateSummaryWindow",
      "dream.dailyCallLimit",
      "dream.model",
      "dream.nightly.at",
      "dream.nightly.enabled",
      "dream.sessionEnd.enabled",
      "limits.description",
      "limits.entryBody",
      "limits.index",
      "limits.injection",
      "pending.expireDays",
      "project.aliases",
      "recall.auto.enabled",
      "recall.auto.maxChars",
      "recall.auto.maxConfirmed",
      "recall.auto.maxPending",
      "semantic.provider",
      "writePolicy.domain",
      "writePolicy.global",
      "writePolicy.profile",
    ]);
    expect(flattened.get("dataDir")).toBe("/tmp/agent/dual-mem");
    expect(flattened.get("limits.index")).toBe(12_000);
    expect(flattened.get("writePolicy.profile")).toBe("confirm");
  });

  it("validates the generated defaults and rejects values the parser rejects", () => {
    const defaults = buildDefaultUserConfig("/tmp/agent", "/tmp/home");
    expect(validateSchemaDocument(schema, defaults)).toEqual([]);
    expect(resolveConfig(defaults).warnings).toEqual([]);
    expect(validateSchemaDocument(schema, { limits: { index: 0 } }).map((i) => i.path)).toContain(
      "limits.index",
    );
    expect(
      validateSchemaDocument(schema, { writePolicy: { global: "nope" } }).map((i) => i.path),
    ).toContain("writePolicy.global");
    expect(
      validateSchemaDocument(schema, { domains: { definitions: { self: "x" } } }).map(
        (i) => i.path,
      ),
    ).toContain("domains.definitions.self");
    expect(
      validateSchemaDocument(schema, { domains: { detectors: { x: { description: "" } } } }).map(
        (i) => i.path,
      ),
    ).toContain("domains.detectors.x");
  });

  it("exposes every schema property through the parsed settings editor schema", () => {
    const settings = dualMemSettingsSchema();
    expect(settings.groups.map((group) => group.title)).toEqual([
      "Storage & limits",
      "Domains",
      "Curate & capture",
      "Dream",
      "Semantic",
      "Recall",
      "Debug & project",
      "Write policy",
    ]);
    for (const [key, node] of Object.entries(schema.properties ?? {})) {
      if (key === "$schema") continue;
      if (node.properties !== undefined && node["x-control"] === undefined) continue;
      expect(() => settings.node(key)).not.toThrow();
    }
    for (const key of [
      "domains.definitions",
      "domains.detectors",
      "domains.defaults",
      "domains.active",
      "dream.model",
      "semantic.provider",
      "project.aliases",
    ]) {
      expect(isSettingCollection(settings.node(key))).toBe(true);
      expect(() => configSchemaNode(key)).not.toThrow();
    }
    for (const leaf of settings.leaves) {
      expect(() => configSchemaNode(leaf.key)).not.toThrow();
    }
  });
});
