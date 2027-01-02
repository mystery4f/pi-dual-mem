/**
 * Runtime view of `pi-dual-mem.schema.json`: cached raw schema, parsed settings
 * editor schema, schema-owned defaults/enums and generic validation helpers.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildSchemaDefaults,
  type JsonSchemaNode,
  readSettingsSchema,
  type SettingsSchema,
  validateSchemaDocument,
} from "@mystery4f/pi-settings";
import {
  validateDomainName,
  validateHostname,
  validateNonEmpty,
  validatePositiveInteger,
  validateTime,
} from "./config-validators.js";
import { displayMemoryPath } from "./display-path.js";

const SCHEMA_PATH = new URL("../pi-dual-mem.schema.json", import.meta.url);

let cachedRaw: JsonSchemaNode | undefined;
let cachedSettings: SettingsSchema | undefined;

/** The raw shipped JSON Schema, cached after first read. */
export function dualMemJsonSchema(): JsonSchemaNode {
  if (cachedRaw !== undefined) return cachedRaw;
  cachedRaw = JSON.parse(readFileSync(SCHEMA_PATH, "utf8")) as JsonSchemaNode;
  return cachedRaw;
}

/** Parsed schema for the config panel, cached after first read. */
export function dualMemSettingsSchema(): SettingsSchema {
  if (cachedSettings !== undefined) return cachedSettings;
  cachedSettings = readSettingsSchema(dualMemJsonSchema(), {
    validators: {
      nonEmpty: validateNonEmpty,
      domainName: validateDomainName,
      hostname: validateHostname,
      time: validateTime,
      positiveInteger: validatePositiveInteger,
    },
  });
  return cachedSettings;
}

function findNode(root: JsonSchemaNode, path: string): JsonSchemaNode {
  let current: JsonSchemaNode = root;
  for (const part of path.split(".")) {
    let properties = current.properties;
    if (properties === undefined && Array.isArray(current.oneOf)) {
      const branch = current.oneOf.find(
        (entry) => entry.properties !== undefined && Object.hasOwn(entry.properties, part),
      );
      properties = branch?.properties;
    }
    const next = properties?.[part];
    if (next === undefined) throw new Error(`Config schema has no node at "${path}"`);
    current = next;
  }
  return current;
}

/** One schema node by dotted document path. */
export function configSchemaNode(path: string): JsonSchemaNode {
  return findNode(dualMemJsonSchema(), path);
}

export interface ConfigDefaultContext {
  readonly agentDir?: string;
  readonly home?: string;
  readonly dataDir?: string;
}

/** The schema default of a field; dynamic fields are computed from context. */
export function configDefaultValue<T>(path: string, context: ConfigDefaultContext = {}): T {
  if (path === "dataDir") {
    return displayMemoryPath(join(context.agentDir ?? "", "dual-mem"), context.home) as T;
  }
  if (path === "debug.path") return join(context.dataDir ?? "", "debug.log") as T;
  const node = configSchemaNode(path);
  if (!Object.hasOwn(node, "default")) {
    throw new Error(`Config schema has no default for "${path}"`);
  }
  return node.default as T;
}

/** Allowed enum values for one schema path. */
export function configEnumValues(path: string): readonly string[] {
  const node = configSchemaNode(path);
  if (!Array.isArray(node.enum)) {
    throw new Error(`Config schema has no enum values at "${path}"`);
  }
  return node.enum.filter((value): value is string => typeof value === "string");
}

/** Build user-config defaults from the schema plus the agent data dir override. */
export function buildDefaultUserConfig(agentDir: string, home: string): Record<string, unknown> {
  const defaults = buildSchemaDefaults(dualMemJsonSchema());
  const result: Record<string, unknown> = {
    dataDir: displayMemoryPath(join(agentDir, "dual-mem"), home),
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (key === "dataDir") continue;
    result[key] = value;
  }
  return result;
}

export { validateSchemaDocument };
