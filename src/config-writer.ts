/**
 * Writing the plugin's own user config file (`<agentDir>/pi-dual-mem.json`).
 * Only that file is touched: it is parsed, checked for shape, changed, backed
 * up once to `<file>.bak` and replaced atomically. Refusals leave the file
 * byte-for-byte unchanged.
 *
 * The file contains top-level scalar keys plus nested groups (limits, domains,
 * project, curate, capture, dream, semantic) and carries a `$schema` pointer to the shipped
 * JSON Schema, so an editor validates it without any extra setup.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  DOMAIN_NAME_PATTERN,
  defaultUserConfig,
  RESERVED_DOMAIN_NAMES,
  SCHEMA_URL,
} from "./config.js";
import { failure, type MemoryResult } from "./store.js";

export interface AddDomainDefinitionInput {
  readonly name: string;
  readonly description: string;
  /** The user config file to change; callers pass `userConfigPath(agentDir)`. */
  readonly configPath: string;
}

export interface DomainDefinitionWrite {
  readonly name: string;
  readonly description: string;
  readonly configPath: string;
  /** Backup path written before the change, absent when the file did not exist yet. */
  readonly backupPath?: string;
}

export interface FillConfigDefaultsInput {
  /** The user config file to fill; callers pass `userConfigPath(agentDir)`. */
  readonly configPath: string;
  /** Overrides the home directory for `~` defaults (tests). */
  readonly home?: string;
}

export interface FillConfigDefaultsResult {
  readonly configPath: string;
  /** Keys added by this call, including nested paths such as `dream.nightly` and `$schema` when missing. */
  readonly addedKeys: readonly string[];
  /** Backup path written before the change, absent when nothing changed or the file did not exist yet. */
  readonly backupPath?: string;
}

interface LoadedConfig {
  readonly raw: string | undefined;
  readonly document: Record<string, unknown>;
}

/**
 * Add one shared-domain definition to the user config file. Refuses an invalid
 * name, a reserved name and an already-defined domain, and refuses to write a
 * file whose JSON or shape it cannot read.
 */
export async function addDomainDefinition(
  input: AddDomainDefinitionInput,
): Promise<MemoryResult<DomainDefinitionWrite>> {
  const name = input.name.trim();
  const description = input.description.trim();
  if (!DOMAIN_NAME_PATTERN.test(name)) {
    return failure(
      "E_INVALID",
      `Invalid domain name "${input.name}". Names start with a lowercase letter and contain only lowercase letters, digits and hyphens (max 64 characters).`,
    );
  }
  if ((RESERVED_DOMAIN_NAMES as readonly string[]).includes(name)) {
    return failure(
      "E_INVALID",
      `"${name}" is reserved: global is the shared library and self is each project's own domain. Pick another name.`,
    );
  }
  if (description === "") {
    return failure(
      "E_INVALID",
      "The domain description must not be empty; one sentence on what belongs here.",
    );
  }
  const configPath = input.configPath;
  const loaded = await loadConfigDocument(configPath);
  if (!loaded.ok) return loaded;
  const { raw, document } = loaded.value;
  const existingDomains = document.domains;
  let domains: Record<string, unknown>;
  if (existingDomains === undefined) {
    domains = {};
  } else if (isPlainObject(existingDomains)) {
    domains = { ...existingDomains };
  } else {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `"domains" in ${configPath} is not an object. Fix it by hand; nothing was written.`,
    );
  }
  const existingDefinitions = domains.definitions;
  let definitions: Record<string, unknown>;
  if (existingDefinitions === undefined) {
    definitions = {};
  } else if (isPlainObject(existingDefinitions)) {
    definitions = { ...existingDefinitions };
  } else {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `"domains.definitions" in ${configPath} is not an object. Fix it by hand; nothing was written.`,
    );
  }
  if (Object.hasOwn(definitions, name)) {
    return failure(
      "E_INVALID",
      `Domain "${name}" is already defined in ${configPath}. Edit the file by hand to change its description.`,
    );
  }
  definitions[name] = description;
  const schema = typeof document.$schema === "string" ? document.$schema : SCHEMA_URL;
  const next = { $schema: schema, ...document, domains: { ...domains, definitions } };
  const written = await writeConfigDocument(configPath, raw, next, "The domain was not created.");
  if (!written.ok) return written;
  return {
    ok: true,
    value: { name, description, configPath, backupPath: written.value },
  };
}

/**
 * Add every missing default value to the user config file so the file shows
 * all available settings. Existing values, unknown keys and key order are kept;
 * `$schema` is kept or added first. A file with every key is left untouched.
 */
export async function fillConfigDefaults(
  input: FillConfigDefaultsInput,
): Promise<MemoryResult<FillConfigDefaultsResult>> {
  const configPath = input.configPath;
  const loaded = await loadConfigDocument(configPath);
  if (!loaded.ok) return loaded;
  const { raw, document } = loaded.value;
  const defaults = defaultUserConfig(dirname(configPath), input.home);
  const hasSchema = typeof document.$schema === "string";
  const schema = hasSchema ? (document.$schema as string) : SCHEMA_URL;
  const next: Record<string, unknown> = { $schema: schema };
  for (const [key, value] of Object.entries(document)) {
    if (key !== "$schema") next[key] = value;
  }
  const addedKeys: string[] = [];
  if (!hasSchema) addedKeys.push("$schema");
  addMissingDefaults(next, defaults, "", addedKeys);
  if (addedKeys.length === 0) {
    return { ok: true, value: { configPath, addedKeys } };
  }
  const written = await writeConfigDocument(
    configPath,
    raw,
    next,
    "The config file was not changed.",
  );
  if (!written.ok) return written;
  return { ok: true, value: { configPath, addedKeys, backupPath: written.value } };
}

function addMissingDefaults(
  target: Record<string, unknown>,
  defaults: Record<string, unknown>,
  prefix: string,
  addedKeys: string[],
): void {
  for (const [key, value] of Object.entries(defaults)) {
    const path = prefix === "" ? key : `${prefix}.${key}`;
    if (!Object.hasOwn(target, key)) {
      target[key] = value;
      addedKeys.push(path);
      continue;
    }
    if (isPlainObject(value) && isPlainObject(target[key])) {
      addMissingDefaults(target[key] as Record<string, unknown>, value, path, addedKeys);
    }
  }
}

async function loadConfigDocument(configPath: string): Promise<MemoryResult<LoadedConfig>> {
  let raw: string | undefined;
  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    raw = undefined;
  }
  if (raw === undefined || raw.trim() === "") {
    return { ok: true, value: { raw, document: {} } };
  }
  try {
    return { ok: true, value: { raw, document: parseObject(raw, configPath) } };
  } catch (error) {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `${configPath} is not a JSON object (${errorText(error)}). Nothing was written.`,
    );
  }
}

async function writeConfigDocument(
  configPath: string,
  raw: string | undefined,
  next: Record<string, unknown>,
  refusalSuffix: string,
): Promise<MemoryResult<string | undefined>> {
  let backupPath: string | undefined;
  try {
    await mkdir(dirname(configPath), { recursive: true });
    if (raw !== undefined) {
      backupPath = `${configPath}.bak`;
      await copyFile(configPath, backupPath);
    }
    const serialized = `${JSON.stringify(next, null, 2)}\n`;
    const temporary = `${configPath}.tmp`;
    await writeFile(temporary, serialized, "utf8");
    await rename(temporary, configPath);
  } catch (error) {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `Could not write ${configPath} (${errorText(error)}). ${refusalSuffix}`,
    );
  }
  return { ok: true, value: backupPath };
}

function parseObject(raw: string, label: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(raw);
  if (!isPlainObject(parsed)) throw new Error(`${label} holds a ${typeof parsed}, not an object`);
  return parsed;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
