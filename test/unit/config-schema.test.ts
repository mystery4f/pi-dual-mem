/**
 * The shipped JSON Schema must stay in step with the keys the config parser
 * reads, including the writePolicy aliases.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultUserConfig, resolveConfig } from "../../src/config.js";

interface ConfigSchema {
  properties: Record<string, unknown> & {
    writePolicy: { properties: Record<string, unknown> };
  };
}

const schema = JSON.parse(
  readFileSync(new URL("../../pi-dual-mem.schema.json", import.meta.url), "utf8"),
) as ConfigSchema;

describe("config schema parity", () => {
  it("lists exactly the user config keys the plugin reads", () => {
    const expected = ["$schema", ...Object.keys(defaultUserConfig("/tmp/agent"))].sort();
    expect(Object.keys(schema.properties).sort()).toEqual(expected);
  });

  it("accepts only the writePolicy keys the parser understands", () => {
    const keys = Object.keys(schema.properties.writePolicy.properties).sort();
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
    const dream = schema.properties.dream as {
      properties: {
        durable?: unknown;
        candidateSummaryWindow: { default?: unknown };
      };
    };
    expect(dream.properties.durable).toBeUndefined();
    const capture = schema.properties.capture as {
      properties: {
        window: { default?: unknown };
        toolCalls: {
          properties: Record<string, { default?: unknown } | undefined>;
        };
      };
    };
    expect(capture.properties.window.default).toBe(120);
    expect(capture.properties.toolCalls.properties.enabled?.default).toBe(false);
    expect(capture.properties.toolCalls.properties.paths?.default).toBe(false);
    expect(capture.properties.toolCalls.properties.failures?.default).toBe(false);
    expect(dream.properties.candidateSummaryWindow.default).toBe(120);
  });
  it("describes debug logging as off by default with an optional path", () => {
    const debug = schema.properties.debug as {
      properties: { enabled: { default?: unknown }; path: { type?: string } };
    };
    expect(debug.properties.enabled.default).toBe(false);
    expect(debug.properties.path.type).toBe("string");
  });
});
