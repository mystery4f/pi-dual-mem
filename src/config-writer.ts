/**
 * Writing a shared-domain definition into the plugin's own user config file
 * (`<agentDir>/pi-dual-mem.json`). Only that file is touched: it is parsed,
 * checked for shape, changed, backed up once to `<file>.bak` and replaced
 * atomically. Refusals leave the file byte-for-byte unchanged.
 *
 * The file is flat (`dataDir`, `domainDefinitions`, ...) and carries a
 * `$schema` pointer to the shipped JSON Schema, so an editor validates it
 * without any extra setup.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { DOMAIN_NAME_PATTERN, RESERVED_DOMAIN_NAMES, SCHEMA_URL } from "./config.js";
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
  let document: Record<string, unknown>;
  let raw: string | undefined;
  try {
    raw = await readFile(configPath, "utf8");
  } catch {
    raw = undefined;
  }
  if (raw === undefined || raw.trim() === "") {
    document = {};
  } else {
    try {
      document = parseObject(raw, configPath);
    } catch (error) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `${configPath} is not a JSON object (${errorText(error)}). Nothing was written.`,
      );
    }
  }
  const existingDefinitions = document.domainDefinitions;
  let definitions: Record<string, unknown>;
  if (existingDefinitions === undefined) {
    definitions = {};
  } else if (isPlainObject(existingDefinitions)) {
    definitions = existingDefinitions;
  } else {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `"domainDefinitions" in ${configPath} is not an object. Fix it by hand; nothing was written.`,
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
  const next = { $schema: schema, ...document, domainDefinitions: definitions };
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
      `Could not write ${configPath} (${errorText(error)}). The domain was not created.`,
    );
  }
  return { ok: true, value: { name, description, configPath, backupPath } };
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
