/**
 * The shipped JSON Schema must stay in step with the config catalog, the
 * config parser and the generated defaults, including nested properties,
 * dynamic map entries, bounds, enums and defaults.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { defaultUserConfig, resolveConfig } from "../../src/config.js";
import {
  CONFIG_FIELDS,
  type ConfigFieldDefinition,
  configField,
} from "../../src/config-catalog.js";

interface SchemaNode {
  type?: string | string[];
  properties?: Record<string, SchemaNode>;
  additionalProperties?: boolean | SchemaNode;
  propertyNames?: { pattern?: string; not?: { enum?: string[] } };
  items?: SchemaNode;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  minLength?: number;
  minItems?: number;
  uniqueItems?: boolean;
  pattern?: string;
  default?: unknown;
  required?: string[];
  anyOf?: Array<{ required?: string[] }>;
  oneOf?: SchemaNode[];
  $ref?: string;
}

interface ConfigSchema extends SchemaNode {
  properties: Record<string, SchemaNode> & {
    writePolicy: { properties: Record<string, SchemaNode> };
  };
  definitions: Record<string, SchemaNode>;
}

const schema = JSON.parse(
  readFileSync(new URL("../../pi-dual-mem.schema.json", import.meta.url), "utf8"),
) as ConfigSchema;

function resolveRef(node: SchemaNode): SchemaNode {
  if (node.$ref === undefined) return node;
  const name = node.$ref.replace("#/definitions/", "");
  const resolved = schema.definitions[name];
  if (resolved === undefined) throw new Error(`Unknown schema ref: ${node.$ref}`);
  return resolved;
}

function objectBranch(node: SchemaNode): SchemaNode | undefined {
  return node.oneOf?.find((item) => item.type === "object");
}

function resolveCatalogPath(path: string): SchemaNode {
  let node: SchemaNode = schema;
  for (const part of path.split(".")) {
    const resolved = resolveRef(node);
    const current = objectBranch(resolved) ?? resolved;
    if (current.properties !== undefined && Object.hasOwn(current.properties, part)) {
      const next = current.properties[part];
      if (next === undefined) throw new Error(`Catalog path not in schema: ${path}`);
      node = next;
      continue;
    }
    if (
      part === "*" &&
      current.additionalProperties !== undefined &&
      typeof current.additionalProperties === "object"
    ) {
      node = current.additionalProperties;
      continue;
    }
    throw new Error(`Catalog path not in schema: ${path} (at ${part})`);
  }
  return resolveRef(node);
}

function expectEntryMatchesSchema(entry: ConfigFieldDefinition, rawNode: SchemaNode): void {
  const node = resolveRef(rawNode);
  const branch = objectBranch(node);
  switch (entry.kind) {
    case "string": {
      expect(node.type).toBe("string");
      expect(node.minLength).toBe(entry.minLength);
      expect(node.pattern).toBe(entry.pattern);
      break;
    }
    case "integer": {
      expect(node.type).toBe("integer");
      expect(node.minimum).toBe(entry.min);
      expect(node.maximum).toBe(entry.max);
      break;
    }
    case "boolean": {
      expect(node.type).toBe("boolean");
      break;
    }
    case "enum": {
      expect(node.enum).toEqual(entry.enumValues);
      if (node.type !== undefined) expect(node.type).toBe("string");
      break;
    }
    case "string-list": {
      expect(node.type).toBe("array");
      if (entry.enumValues === undefined) expect(node.items?.type).toBe("string");
      else expect([undefined, "string"]).toContain(node.items?.type);
      expect(node.items?.enum).toEqual(entry.enumValues);
      expect(node.items?.minLength).toBe(entry.itemMinLength);
      expect(node.minItems).toBe(entry.minItems);
      expect(node.uniqueItems === true).toBe(entry.uniqueItems === true);
      break;
    }
    case "string-map": {
      expect(node.type).toBe("object");
      expect(node.additionalProperties).toEqual({ type: "string" });
      expect(node.propertyNames).toBeUndefined();
      break;
    }
    case "domain-definition-map": {
      expect(node.type).toBe("object");
      expect(node.propertyNames?.pattern).toBe(entry.keyPattern);
      expect(node.propertyNames?.not?.enum).toEqual(entry.keyReservedNames);
      expect(node.additionalProperties).toMatchObject({ type: "string", minLength: 1 });
      break;
    }
    case "domain-detector-map": {
      expect(node.type).toBe("object");
      expect(node.propertyNames?.pattern).toBe(entry.keyPattern);
      expect(node.propertyNames?.not?.enum).toEqual(entry.keyReservedNames);
      break;
    }
    case "nullable-object": {
      expect(node.oneOf).toBeDefined();
      expect(node.oneOf?.some((item) => item.type === "null")).toBe(true);
      expect(branch?.required).toEqual(entry.required);
      expect(branch?.additionalProperties).toBe(false);
      break;
    }
    case "object": {
      expect(node.type).toBe("object");
      expect(node.required).toEqual(entry.required);
      expect(node.additionalProperties).toBe(false);
      expect(node.anyOf?.map((item) => item.required)).toEqual(entry.anyOfRequired);
      break;
    }
  }
  if (Object.hasOwn(node, "default")) {
    expect(entry.defaultValueFactory).toBeUndefined();
    expect(entry.defaultValue).toEqual(node.default);
  } else if (entry.defaultValueFactory !== undefined) {
    expect(node.default).toBeUndefined();
  }
}

function collectSchemaNodes(): {
  nodes: Map<string, SchemaNode>;
  containers: Set<string>;
} {
  const nodes = new Map<string, SchemaNode>();
  const containers = new Set<string>();
  const visit = (path: string, rawNode: SchemaNode): void => {
    const node = resolveRef(rawNode);
    nodes.set(path, node);
    if (node.oneOf !== undefined) {
      const branch = objectBranch(node);
      if (branch?.properties !== undefined) {
        for (const [key, child] of Object.entries(branch.properties)) {
          visit(`${path}.${key}`, child);
        }
      }
      return;
    }
    if (node.properties !== undefined) {
      containers.add(path);
      for (const [key, child] of Object.entries(node.properties)) {
        visit(`${path}.${key}`, child);
      }
    }
    if (node.additionalProperties !== undefined && typeof node.additionalProperties === "object") {
      visit(`${path}.*`, node.additionalProperties);
    }
  };
  for (const [key, node] of Object.entries(schema.properties)) visit(key, node);
  return { nodes, containers };
}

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

  it("represents every nested schema property and dynamic map entry in the catalog", () => {
    const { nodes, containers } = collectSchemaNodes();
    const catalogByPath = new Map(CONFIG_FIELDS.map((field) => [field.path, field]));
    for (const [path, node] of nodes) {
      const entry = catalogByPath.get(path);
      if (entry !== undefined) {
        expectEntryMatchesSchema(entry, node);
        continue;
      }
      expect(containers.has(path)).toBe(true);
      expect(CONFIG_FIELDS.some((field) => field.path.startsWith(`${path}.`))).toBe(true);
      if (Object.hasOwn(node, "default")) {
        throw new Error(`Schema default has no catalog entry: ${path}`);
      }
    }
    for (const entry of CONFIG_FIELDS) {
      expect(() => resolveCatalogPath(entry.path)).not.toThrow();
    }
    expect(new Set(CONFIG_FIELDS.map((field) => field.path)).size).toBe(CONFIG_FIELDS.length);
  });

  it("generates defaultUserConfig from the catalog and covers every default key", () => {
    const agentDir = "/tmp/agent";
    const home = "/tmp/home";
    const defaults = defaultUserConfig(agentDir, home);
    const flattened = new Map<string, unknown>();
    flattenDefaults(defaults, "", flattened);
    const catalogDefaults = CONFIG_FIELDS.filter((field) => field.defaultUserConfig === true)
      .map((field) => field.path)
      .sort();
    expect([...flattened.keys()].sort()).toEqual(catalogDefaults);
    for (const [path, value] of flattened) {
      const entry = configField(path);
      const expected =
        entry.defaultValueFactory !== undefined
          ? entry.defaultValueFactory({ agentDir, home })
          : entry.defaultValue;
      expect(value).toEqual(expected);
    }
  });
});
