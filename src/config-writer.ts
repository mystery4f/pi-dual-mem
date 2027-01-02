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

import { dirname } from "node:path";
import {
  configLockPath,
  fillConfigFileDefaults,
  type JsonObject,
  loadConfigFile,
  loadConfigDraft as loadSharedConfigDraft,
  saveConfigFile,
  withConfigLock,
  writeConfigDocument as writeSharedConfigDocument,
} from "@mystery4f/pi-settings";
import { BUILT_IN_DOMAINS } from "./builtin-domains.js";
import { defaultUserConfig, resolveConfig, SCHEMA_URL } from "./config.js";
import { findUnsafeContent } from "./content-safety.js";
import { domainNameIssue } from "./domain-name.js";
import { failure, type MemoryResult } from "./store.js";

export { configLockPath, withConfigLock };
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

/** Lock file serializing read-modify-write cycles on one config file. */

/** Default sentence fragment naming the built-in libraries in a reserved-name refusal. */
const DEFAULT_RESERVED_LIBRARIES =
  "global is the shared library and self is each project's own domain";

/** Options shared by the domain-definition validators. */
export interface DomainDefinitionValidationOptions {
  /** Sentence fragment naming the libraries a reserved-name refusal lists. */
  readonly reservedLibraries?: string;
  /** Also reject prompt-shaped content in the description (proposal dry runs). */
  readonly checkDescriptionSafety?: boolean;
}

/** Validate and normalize one shared-domain name; used by writers and bundle dry runs. */
export function validateDomainName(
  input: string,
  options: DomainDefinitionValidationOptions = {},
): MemoryResult<string> {
  const name = input.trim();
  const issue = domainNameIssue(name);
  if (issue === "pattern") {
    return failure(
      "E_INVALID",
      `Invalid domain name "${input}". Names start with a lowercase letter and contain only lowercase letters, digits and hyphens (max 64 characters).`,
    );
  }
  if (issue === "reserved") {
    return failure(
      "E_INVALID",
      `"${name}" is reserved: ${options.reservedLibraries ?? DEFAULT_RESERVED_LIBRARIES}. Pick another name.`,
    );
  }
  return { ok: true, value: name };
}

/** Validate and normalize one shared-domain description. */
export function validateDomainDescription(
  input: string,
  options: DomainDefinitionValidationOptions = {},
): MemoryResult<string> {
  const description = input.trim();
  if (description === "") {
    return failure(
      "E_INVALID",
      "The domain description must not be empty; one sentence on what belongs here.",
    );
  }
  if (options.checkDescriptionSafety === true) {
    const unsafe = findUnsafeContent("description", description);
    if (unsafe !== undefined) return failure("E_INVALID", unsafe);
  }
  return { ok: true, value: description };
}

/** Validate both fields of one shared-domain definition. */
export function validateDomainFields(
  inputName: string,
  inputDescription: string,
  options: DomainDefinitionValidationOptions = {},
): MemoryResult<{ name: string; description: string }> {
  const name = validateDomainName(inputName, options);
  if (!name.ok) return name;
  const description = validateDomainDescription(inputDescription, options);
  if (!description.ok) return description;
  return { ok: true, value: { name: name.value, description: description.value } };
}

/**
 * Add one shared-domain definition to the user config file. Refuses an invalid
 * name, a reserved name and an already-defined domain, and refuses to write a
 * file whose JSON or shape it cannot read.
 */
export async function addDomainDefinition(
  input: AddDomainDefinitionInput,
): Promise<MemoryResult<DomainDefinitionWrite>> {
  return withConfigLock(input.configPath, () => addDomainDefinitionUnlocked(input));
}

/** Add a domain definition while the caller already holds configLockPath(input.configPath). */
export async function addDomainDefinitionUnlocked(
  input: AddDomainDefinitionInput,
): Promise<MemoryResult<DomainDefinitionWrite>> {
  const fields = validateDomainFields(input.name, input.description);
  if (!fields.ok) return fields;
  const { name, description } = fields.value;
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
      `Domain "${name}" is already defined in ${configPath}. Use dual_mem_update_domain to change its description.`,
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

export interface UpdateDomainDefinitionInput {
  readonly name: string;
  readonly description: string;
  /** The user config file to change; callers pass `userConfigPath(agentDir)`. */
  readonly configPath: string;
}

export interface ActivateProjectDomainInput {
  readonly name: string;
  /** The project config file to change; callers pass `projectConfigPath(cwd)`. */
  readonly configPath: string;
  /** Effective active domains when the project file does not set `domains.active` yet. */
  readonly activeFallback: readonly string[];
}

export interface ProjectDomainActivation {
  readonly name: string;
  readonly configPath: string;
  readonly changed: boolean;
  readonly backupPath?: string;
}

/**
 * Change one shared-domain description in the user config file. Validation and
 * backup rules match addDomainDefinition.
 */
export async function updateDomainDefinition(
  input: UpdateDomainDefinitionInput,
): Promise<MemoryResult<DomainDefinitionWrite>> {
  return withConfigLock(input.configPath, () => updateDomainDefinitionUnlocked(input));
}

/** Update a domain definition while the caller already holds configLockPath(input.configPath). */
export async function updateDomainDefinitionUnlocked(
  input: UpdateDomainDefinitionInput,
): Promise<MemoryResult<DomainDefinitionWrite>> {
  const fields = validateDomainFields(input.name, input.description);
  if (!fields.ok) return fields;
  const { name, description } = fields.value;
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
  if (
    !Object.hasOwn(definitions, name) &&
    !BUILT_IN_DOMAINS.some((domain) => domain.name === name)
  ) {
    return failure(
      "E_INVALID",
      `Domain "${name}" is not defined in ${configPath}; use dual_mem_create_domain to define it first.`,
    );
  }
  definitions[name] = description;
  const schema = typeof document.$schema === "string" ? document.$schema : SCHEMA_URL;
  const next = { $schema: schema, ...document, domains: { ...domains, definitions } };
  const written = await writeConfigDocument(configPath, raw, next, "The domain was not updated.");
  if (!written.ok) return written;
  return {
    ok: true,
    value: { name, description, configPath, backupPath: written.value },
  };
}

/**
 * Add a shared domain to a project's active domain list, seeding the list
 * from the effective active domains when the project file has none yet.
 */
export async function activateProjectDomain(
  input: ActivateProjectDomainInput,
): Promise<MemoryResult<ProjectDomainActivation>> {
  return withConfigLock(input.configPath, () => activateProjectDomainUnlocked(input));
}

/** Activate a project domain while the caller already holds configLockPath(input.configPath). */
export async function activateProjectDomainUnlocked(
  input: ActivateProjectDomainInput,
): Promise<MemoryResult<ProjectDomainActivation>> {
  const nameResult = validateDomainName(input.name);
  if (!nameResult.ok) return nameResult;
  const name = nameResult.value;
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
  let active: string[];
  if (domains.active === undefined) {
    active = input.activeFallback.filter((value): value is string => typeof value === "string");
  } else if (Array.isArray(domains.active)) {
    active = domains.active.filter((value): value is string => typeof value === "string");
  } else {
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `"domains.active" in ${configPath} is not an array. Fix it by hand; nothing was written.`,
    );
  }
  if (active.includes(name)) {
    return { ok: true, value: { name, configPath, changed: false } };
  }
  active = [...active, name];
  const schema = typeof document.$schema === "string" ? document.$schema : SCHEMA_URL;
  const next = { $schema: schema, ...document, domains: { ...domains, active } };
  const written = await writeConfigDocument(
    configPath,
    raw,
    next,
    "The project domain activation was not written.",
  );
  if (!written.ok) return written;
  return { ok: true, value: { name, configPath, changed: true, backupPath: written.value } };
}

/**
 * Add every missing default value to the user config file so the file shows
 * all available settings. Existing values, unknown keys and key order are kept;
 * `$schema` is kept or added first. A file with every key is left untouched.
 */
export async function fillConfigDefaults(
  input: FillConfigDefaultsInput,
): Promise<MemoryResult<FillConfigDefaultsResult>> {
  const outcome = await fillConfigFileDefaults({
    configPath: input.configPath,
    defaults: defaultUserConfig(dirname(input.configPath), input.home) as JsonObject,
    metaKey: "$schema",
    metaValue: SCHEMA_URL,
  });
  if (outcome.ok) return { ok: true, value: outcome.value };
  return failure("E_MEMORY_UNAVAILABLE", outcome.error.message);
}

/** Draft loaded for the interactive config panel; defaults and `$schema` are shown in the editor. */
export interface ConfigDraft {
  readonly configPath: string;
  readonly document: Record<string, unknown>;
}

export interface SaveConfigDraftInput {
  readonly configPath: string;
  readonly document: Record<string, unknown>;
}

export interface SaveConfigDraftResult {
  readonly changed: boolean;
  /** Backup path written before the change, absent when nothing changed or the file did not exist yet. */
  readonly backupPath?: string;
}

/**
 * Load the user config for the config panel: existing keys, unknown keys and
 * `$schema` stay as they are, while every missing default key is overlaid in
 * memory so the panel can show and edit the full configuration.
 */
export async function loadConfigDraft(configPath: string): Promise<MemoryResult<ConfigDraft>> {
  const loaded = await loadSharedConfigDraft(configPath, {
    defaults: defaultUserConfig(dirname(configPath)) as JsonObject,
    metaKey: "$schema",
    metaValue: SCHEMA_URL,
  });
  if (!loaded.ok) {
    const message =
      loaded.error.kind === "parse" || loaded.error.kind === "shape"
        ? `${configPath} is not a JSON object (${loaded.error.message}). Nothing was written.`
        : `${configPath} could not be read (${loaded.error.message}). Nothing was written.`;
    return failure("E_MEMORY_UNAVAILABLE", message);
  }
  return {
    ok: true,
    value: { configPath, document: loaded.value.document as Record<string, unknown> },
  };
}

/**
 * Validate and save a config panel draft. Any resolver warning refuses the
 * whole write; a changed file is backed up to `<file>.bak` and replaced
 * atomically. Existing unknown keys stay in the saved document.
 */
export async function saveConfigDraft(
  input: SaveConfigDraftInput,
): Promise<MemoryResult<SaveConfigDraftResult>> {
  const outcome = await saveConfigFile({
    configPath: input.configPath,
    document: input.document as JsonObject,
    metaKey: "$schema",
    metaValue: SCHEMA_URL,
    validate: (document) => resolveConfig(document as Record<string, unknown>).warnings,
    refusalSuffix: "The config file was not changed.",
  });
  if (outcome.ok) return { ok: true, value: outcome.value };
  if (outcome.error.kind === "validate") return failure("E_INVALID", outcome.error.message);
  return failure("E_MEMORY_UNAVAILABLE", outcome.error.message);
}

async function loadConfigDocument(configPath: string): Promise<MemoryResult<LoadedConfig>> {
  const loaded = await loadConfigFile(configPath);
  if (!loaded.ok) {
    if (loaded.error.kind === "read") return { ok: true, value: { raw: undefined, document: {} } };
    return failure(
      "E_MEMORY_UNAVAILABLE",
      `${configPath} is not a JSON object (${loaded.error.message}). Nothing was written.`,
    );
  }
  return {
    ok: true,
    value: {
      raw: loaded.value.raw,
      document: loaded.value.document as Record<string, unknown>,
    },
  };
}

async function writeConfigDocument(
  configPath: string,
  raw: string | undefined,
  next: Record<string, unknown>,
  refusalSuffix: string,
): Promise<MemoryResult<string | undefined>> {
  const written = await writeSharedConfigDocument(configPath, next as JsonObject, {
    raw,
    refusalSuffix,
  });
  if (!written.ok) return failure("E_MEMORY_UNAVAILABLE", written.error.message);
  return { ok: true, value: written.value.backupPath };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
