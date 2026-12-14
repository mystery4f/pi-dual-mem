/**
 * Writing a shared-domain definition into the user-level settings file. Only
 * the `pi-dual-mem.domainDefinitions` key is touched: the file is parsed,
 * checked for shape, changed, backed up once to `settings.json.bak` and
 * replaced atomically. Refusals leave the file byte-for-byte unchanged.
 *
 * Editing the user settings file directly is the one surface pi does not
 * expose through its extension API, so a wrong shape here could corrupt every
 * pi setting: every unknown key and value is carried over untouched.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { copyFile, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { DOMAIN_NAME_PATTERN, RESERVED_DOMAIN_NAMES, SETTINGS_KEY } from "./config.js";
import { failure, type MemoryResult } from "./store.js";

export interface AddDomainDefinitionInput {
  readonly name: string;
  readonly description: string;
  /** Defaults to the user settings file under the pi agent directory. */
  readonly settingsPath?: string;
}

export interface DomainDefinitionWrite {
  readonly name: string;
  readonly description: string;
  readonly settingsPath: string;
  /** Backup path written before the change, absent when the file did not exist yet. */
  readonly backupPath?: string;
}

/** Resolve the user-level settings file the same way pi and the scripts do. */
export function userSettingsPath(): string {
  return join(getAgentDir(), "settings.json");
}

/**
 * Add one shared-domain definition to the user settings file. Refuses an
 * invalid name, a reserved name and an already-defined domain, and refuses to
 * write a file whose JSON or pi-dual-mem shape it cannot read.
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
  const settingsPath = input.settingsPath ?? userSettingsPath();
  let settings: Record<string, unknown>;
  let raw: string | undefined;
  try {
    raw = await readFile(settingsPath, "utf8");
  } catch {
    raw = undefined;
  }
  if (raw === undefined || raw.trim() === "") {
    settings = {};
  } else {
    try {
      settings = parseObject(raw, "settings.json");
    } catch (error) {
      return failure(
        "E_MEMORY_UNAVAILABLE",
        `${settingsPath} is not a JSON object (${errorText(error)}). Nothing was written.`,
      );
    }
  }
  const existingSection = settings[SETTINGS_KEY];
  let section: Record<string, unknown>;
  if (existingSection === undefined) {
    section = {};
  } else if (isPlainObject(existingSection)) {
    section = existingSection;
  } else {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `The "${SETTINGS_KEY}" key in ${settingsPath} is not an object. Fix it by hand; nothing was written.`,
    );
  }
  const existingDefinitions = section.domainDefinitions;
  let definitions: Record<string, unknown>;
  if (existingDefinitions === undefined) {
    definitions = {};
  } else if (isPlainObject(existingDefinitions)) {
    definitions = existingDefinitions;
  } else {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `"${SETTINGS_KEY}.domainDefinitions" in ${settingsPath} is not an object. Fix it by hand; nothing was written.`,
    );
  }
  if (Object.hasOwn(definitions, name)) {
    return failure(
      "E_INVALID",
      `Domain "${name}" is already defined in ${settingsPath}. Edit the file by hand to change its description.`,
    );
  }
  definitions[name] = description;
  section.domainDefinitions = definitions;
  settings[SETTINGS_KEY] = section;
  let backupPath: string | undefined;
  try {
    if (raw !== undefined) {
      backupPath = `${settingsPath}.bak`;
      await copyFile(settingsPath, backupPath);
    }
    const serialized = `${JSON.stringify(settings, null, 2)}\n`;
    const temporary = `${settingsPath}.tmp`;
    await writeFile(temporary, serialized, "utf8");
    await rename(temporary, settingsPath);
  } catch (error) {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `Could not write ${settingsPath} (${errorText(error)}). The domain was not created.`,
    );
  }
  return { ok: true, value: { name, description, settingsPath, backupPath } };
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
