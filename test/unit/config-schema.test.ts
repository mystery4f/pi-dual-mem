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
    const expected = [
      "$schema",
      "projectKey",
      ...Object.keys(defaultUserConfig("/tmp/agent")),
    ].sort();
    expect(Object.keys(schema.properties).sort()).toEqual(expected);
  });

  it("accepts only the writePolicy keys the parser understands", () => {
    const keys = Object.keys(schema.properties.writePolicy.properties).sort();
    expect(keys).toEqual(["domain", "global", "project", "self"]);
    for (const key of keys) {
      const config = resolveConfig({ writePolicy: { [key]: "confirm" } });
      expect(config.warnings).toEqual([]);
      expect(key === "global" ? config.writePolicy.global : config.writePolicy.domain).toBe(
        "confirm",
      );
    }
  });
  it("defaults durable dreaming on in the schema", () => {
    const durable = schema.properties["dream.durable"] as {
      properties: { enabled: { default?: unknown } };
    };
    expect(durable.properties.enabled.default).toBe(true);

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
    expect(
      (schema.properties["dream.candidateSummaryWindow"] as { default?: unknown }).default,
    ).toBe(120);
  });
});
