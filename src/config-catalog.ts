/**
 * The config field catalog: one table for every property of
 * `pi-dual-mem.schema.json`, including nested and dynamic object fields. The
 * schema stays the editor-facing contract (ADR-0035); this catalog is the
 * runtime, panel and defaults view of the same fields and is checked against
 * the schema by `test/unit/config-schema.test.ts` (ADR-0082).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { join } from "node:path";
import { displayMemoryPath } from "./display-path.js";
import { DETECTOR_OS_VALUES } from "./domain-detector.js";
import { DOMAIN_NAME_PATTERN, isValidDomainName, RESERVED_DOMAIN_NAMES } from "./domain-name.js";

export const WRITE_POLICIES = ["auto", "confirm", "off"] as const;
export const DREAM_THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

export const DEFAULT_INDEX_CHAR_LIMIT = 12_000;
export const DEFAULT_INJECTION_CHAR_LIMIT = 30_000;
export const DEFAULT_ENTRY_BODY_CHAR_LIMIT = 4_000;
export const DEFAULT_DESCRIPTION_CHAR_LIMIT = 200;
export const DEFAULT_CURATE_HEURISTICS = true;
export const DEFAULT_CURATE_MAX_PENDING = 5;
export const DEFAULT_PENDING_EXPIRE_DAYS = 7;
export const DEFAULT_CAPTURE_ASSISTANT = false;
export const DEFAULT_CAPTURE_THINKING = false;
export const DEFAULT_CAPTURE_WINDOW = 120;
export const DEFAULT_CAPTURE_TOOL_CALLS_ENABLED = false;
export const DEFAULT_CAPTURE_TOOL_CALLS_PATHS = false;
export const DEFAULT_CAPTURE_TOOL_CALLS_FAILURES = false;
export const DEFAULT_CANDIDATE_SUMMARY_WINDOW = 120;
export const DEFAULT_DREAM_DAILY_CALL_LIMIT = 10;
export const DEFAULT_DEBUG_ENABLED = false;
export const DEFAULT_RECALL_AUTO_ENABLED = false;
export const DEFAULT_RECALL_MAX_CONFIRMED = 0;
export const DEFAULT_RECALL_MAX_PENDING = 2;
export const DEFAULT_RECALL_MAX_CHARS = 1_200;
export const DEFAULT_DREAM_NIGHTLY_AT = "03:00";
export const RECALL_ITEM_LIMIT_RANGE = { min: 0, max: 10 } as const;
export const RECALL_MAX_CHARS_RANGE = { min: 200, max: 4_000 } as const;
export const NIGHTLY_AT_PATTERN_SOURCE = "^([01][0-9]|2[0-3]):[0-5][0-9]$";
export const NIGHTLY_AT_PATTERN = new RegExp(NIGHTLY_AT_PATTERN_SOURCE);

export type ConfigFieldValidator = (value: string) => string | undefined;

export const PANEL_INTEGER_ERROR = "Enter a positive whole number.";

export function parsePositiveInteger(value: string): number | undefined {
  if (!/^\d+$/.test(value)) return undefined;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return undefined;
  return parsed;
}

export const validateNonEmpty: ConfigFieldValidator = (value) =>
  value === "" ? "Value cannot be empty." : undefined;

export const validateDomainName: ConfigFieldValidator = (value) => {
  if (value === "") return "Value cannot be empty.";
  if (!isValidDomainName(value)) {
    return "Use a lowercase domain name (letters, digits, hyphens; max 64; not global or self).";
  }
  return undefined;
};

export const validateHostname: ConfigFieldValidator = (value) => {
  if (value === "") return "Value cannot be empty.";
  if (/\s/.test(value)) return "Hostnames cannot contain spaces.";
  return undefined;
};

export function isValidNightlyAt(value: string): boolean {
  return NIGHTLY_AT_PATTERN.test(value);
}

export const validateTime: ConfigFieldValidator = (value) =>
  isValidNightlyAt(value) ? undefined : 'Use 24-hour time HH:MM, for example "03:00".';

export const validatePositiveInteger: ConfigFieldValidator = (value) =>
  parsePositiveInteger(value) === undefined ? PANEL_INTEGER_ERROR : undefined;

export type ConfigFieldKind =
  | "string"
  | "integer"
  | "boolean"
  | "enum"
  | "string-list"
  | "string-map"
  | "domain-definition-map"
  | "domain-detector-map"
  | "nullable-object"
  | "object";

export type ConfigPanelKind = "text" | "integer" | "boolean" | "enum" | "optional-enum" | "open";

export type ConfigPanelPage =
  | "definitions"
  | "detectors"
  | "defaults"
  | "active"
  | "aliases"
  | "model"
  | "semantic";

export interface ConfigDefaultContext {
  readonly agentDir?: string;
  readonly home?: string;
  readonly dataDir?: string;
}

export interface ConfigFieldDefinition {
  /** Dotted path in the config document; `*` marks a dynamic map entry. */
  readonly path: string;
  readonly kind: ConfigFieldKind;
  readonly defaultValue?: unknown;
  readonly defaultValueFactory?: (context: ConfigDefaultContext) => unknown;
  readonly min?: number;
  readonly max?: number;
  readonly minLength?: number;
  readonly itemMinLength?: number;
  readonly minItems?: number;
  readonly uniqueItems?: boolean;
  readonly enumValues?: readonly string[];
  readonly pattern?: string;
  readonly keyPattern?: string;
  readonly keyReservedNames?: readonly string[];
  readonly required?: readonly string[];
  readonly anyOfRequired?: readonly (readonly string[])[];
  /** Label shown in the config panel. */
  readonly label: string;
  /** Group tab in the config panel. */
  readonly group: string;
  /** Position in the config panel root list; absent for non-root fields. */
  readonly panelOrder?: number;
  readonly panelKind?: ConfigPanelKind;
  readonly page?: ConfigPanelPage;
  readonly optional?: boolean;
  readonly validate?: ConfigFieldValidator;
  /** Whether `defaultUserConfig()` writes this field. */
  readonly defaultUserConfig?: boolean;
}

const DOMAIN_KEY_METADATA = {
  keyPattern: DOMAIN_NAME_PATTERN.source,
  keyReservedNames: RESERVED_DOMAIN_NAMES,
} as const;

/**
 * Every schema property in config-document order (the same order as the
 * generated defaults), including dynamic detector/map entries. Panel order is
 * carried separately by `panelOrder`.
 */
export const CONFIG_FIELDS: readonly ConfigFieldDefinition[] = [
  {
    path: "$schema",
    kind: "string",
    label: "$schema",
    group: "Meta",
  },
  {
    path: "dataDir",
    kind: "string",
    defaultValueFactory: ({ agentDir = "", home }) =>
      displayMemoryPath(join(agentDir, "dual-mem"), home),
    label: "Data directory",
    group: "Storage & limits",
    panelOrder: 0,
    panelKind: "text",
    validate: validateNonEmpty,
    defaultUserConfig: true,
  },
  {
    path: "limits.index",
    kind: "integer",
    defaultValue: DEFAULT_INDEX_CHAR_LIMIT,
    min: 1,
    label: "Index character limit",
    group: "Storage & limits",
    panelOrder: 1,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "limits.injection",
    kind: "integer",
    defaultValue: DEFAULT_INJECTION_CHAR_LIMIT,
    min: 1,
    label: "Injection character limit",
    group: "Storage & limits",
    panelOrder: 2,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "limits.entryBody",
    kind: "integer",
    defaultValue: DEFAULT_ENTRY_BODY_CHAR_LIMIT,
    min: 1,
    label: "Entry body limit",
    group: "Storage & limits",
    panelOrder: 3,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "limits.description",
    kind: "integer",
    defaultValue: DEFAULT_DESCRIPTION_CHAR_LIMIT,
    min: 1,
    label: "Description limit",
    group: "Storage & limits",
    panelOrder: 4,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "domains.definitions",
    kind: "domain-definition-map",
    defaultValue: {},
    ...DOMAIN_KEY_METADATA,
    label: "Domain definitions",
    group: "Domains",
    panelOrder: 7,
    panelKind: "open",
    page: "definitions",
    validate: validateDomainName,
    defaultUserConfig: true,
  },
  {
    path: "domains.definitions.*",
    kind: "string",
    minLength: 1,
    label: "Domain definition description",
    group: "Domains",
    validate: validateNonEmpty,
  },
  {
    path: "domains.detectors",
    kind: "domain-detector-map",
    defaultValue: {},
    ...DOMAIN_KEY_METADATA,
    label: "Domain detectors",
    group: "Domains",
    panelOrder: 8,
    panelKind: "open",
    page: "detectors",
    validate: validateDomainName,
    defaultUserConfig: true,
  },
  {
    path: "domains.detectors.*",
    kind: "object",
    required: ["description"],
    anyOfRequired: [["os"], ["hostname"]],
    label: "Domain detector rule",
    group: "Domains",
  },
  {
    path: "domains.detectors.*.description",
    kind: "string",
    minLength: 1,
    label: "Detector description",
    group: "Domains",
    validate: validateNonEmpty,
  },
  {
    path: "domains.detectors.*.os",
    kind: "string-list",
    enumValues: DETECTOR_OS_VALUES,
    minItems: 1,
    uniqueItems: true,
    label: "Detector OS",
    group: "Domains",
  },
  {
    path: "domains.detectors.*.hostname",
    kind: "string-list",
    itemMinLength: 1,
    minItems: 1,
    uniqueItems: true,
    label: "Detector hostnames",
    group: "Domains",
    validate: validateHostname,
  },
  {
    path: "domains.defaults",
    kind: "string-list",
    defaultValue: [],
    uniqueItems: true,
    label: "Default domains",
    group: "Domains",
    panelOrder: 5,
    panelKind: "open",
    page: "defaults",
    validate: validateDomainName,
    defaultUserConfig: true,
  },
  {
    path: "domains.active",
    kind: "string-list",
    defaultValue: [],
    uniqueItems: true,
    label: "Active domains",
    group: "Domains",
    panelOrder: 6,
    panelKind: "open",
    page: "active",
    validate: validateDomainName,
    defaultUserConfig: true,
  },
  {
    path: "curate.heuristics",
    kind: "boolean",
    defaultValue: DEFAULT_CURATE_HEURISTICS,
    label: "Heuristic curation",
    group: "Curate & capture",
    panelOrder: 9,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "curate.maxPending",
    kind: "integer",
    defaultValue: DEFAULT_CURATE_MAX_PENDING,
    min: 1,
    label: "Max pending writes",
    group: "Curate & capture",
    panelOrder: 10,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "pending.expireDays",
    kind: "integer",
    defaultValue: DEFAULT_PENDING_EXPIRE_DAYS,
    min: 1,
    label: "Pending expiry (days)",
    group: "Curate & capture",
    panelOrder: 11,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "capture.assistant",
    kind: "boolean",
    defaultValue: DEFAULT_CAPTURE_ASSISTANT,
    label: "Capture assistant text",
    group: "Curate & capture",
    panelOrder: 12,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "capture.thinking",
    kind: "boolean",
    defaultValue: DEFAULT_CAPTURE_THINKING,
    label: "Capture thinking text",
    group: "Curate & capture",
    panelOrder: 13,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "capture.window",
    kind: "integer",
    defaultValue: DEFAULT_CAPTURE_WINDOW,
    min: 1,
    label: "Capture window (messages)",
    group: "Curate & capture",
    panelOrder: 14,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "capture.toolCalls.enabled",
    kind: "boolean",
    defaultValue: DEFAULT_CAPTURE_TOOL_CALLS_ENABLED,
    label: "Capture tool calls",
    group: "Curate & capture",
    panelOrder: 15,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "capture.toolCalls.paths",
    kind: "boolean",
    defaultValue: DEFAULT_CAPTURE_TOOL_CALLS_PATHS,
    label: "Capture tool call paths",
    group: "Curate & capture",
    panelOrder: 16,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "capture.toolCalls.failures",
    kind: "boolean",
    defaultValue: DEFAULT_CAPTURE_TOOL_CALLS_FAILURES,
    label: "Capture tool call failures",
    group: "Curate & capture",
    panelOrder: 17,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "dream.model",
    kind: "nullable-object",
    defaultValue: null,
    required: ["provider", "id"],
    label: "Dream model",
    group: "Dream",
    panelOrder: 18,
    panelKind: "open",
    page: "model",
    defaultUserConfig: true,
  },
  {
    path: "dream.model.provider",
    kind: "string",
    minLength: 1,
    label: "Dream model provider",
    group: "Dream",
    validate: validateNonEmpty,
  },
  {
    path: "dream.model.id",
    kind: "string",
    minLength: 1,
    label: "Dream model id",
    group: "Dream",
    validate: validateNonEmpty,
  },
  {
    path: "dream.model.thinking",
    kind: "enum",
    enumValues: DREAM_THINKING_LEVELS,
    label: "Dream thinking level",
    group: "Dream",
  },
  {
    path: "dream.nightly.enabled",
    kind: "boolean",
    defaultValue: false,
    label: "Nightly dream",
    group: "Dream",
    panelOrder: 19,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "dream.nightly.at",
    kind: "string",
    defaultValue: DEFAULT_DREAM_NIGHTLY_AT,
    pattern: NIGHTLY_AT_PATTERN_SOURCE,
    label: "Nightly dream time",
    group: "Dream",
    panelOrder: 20,
    panelKind: "text",
    validate: validateTime,
    defaultUserConfig: true,
  },
  {
    path: "dream.sessionEnd.enabled",
    kind: "boolean",
    defaultValue: false,
    label: "Session-end dream",
    group: "Dream",
    panelOrder: 21,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "dream.dailyCallLimit",
    kind: "integer",
    defaultValue: DEFAULT_DREAM_DAILY_CALL_LIMIT,
    min: 1,
    label: "Dream daily call limit",
    group: "Dream",
    panelOrder: 21,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "dream.candidateSummaryWindow",
    kind: "integer",
    defaultValue: DEFAULT_CANDIDATE_SUMMARY_WINDOW,
    min: 1,
    label: "Candidate summary window",
    group: "Dream",
    panelOrder: 22,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "semantic.provider",
    kind: "nullable-object",
    defaultValue: null,
    required: ["command"],
    label: "Semantic search provider",
    group: "Semantic",
    panelOrder: 23,
    panelKind: "open",
    page: "semantic",
    defaultUserConfig: true,
  },
  {
    path: "semantic.provider.command",
    kind: "string",
    minLength: 1,
    label: "Semantic provider command",
    group: "Semantic",
    validate: validateNonEmpty,
  },
  {
    path: "semantic.provider.args",
    kind: "string-list",
    label: "Semantic provider args",
    group: "Semantic",
    validate: validateNonEmpty,
  },
  {
    path: "recall.auto.enabled",
    kind: "boolean",
    defaultValue: DEFAULT_RECALL_AUTO_ENABLED,
    label: "Automatic recall",
    group: "Recall",
    panelOrder: 24,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "recall.auto.maxConfirmed",
    kind: "integer",
    defaultValue: DEFAULT_RECALL_MAX_CONFIRMED,
    min: RECALL_ITEM_LIMIT_RANGE.min,
    max: RECALL_ITEM_LIMIT_RANGE.max,
    label: "Recall confirmed limit",
    group: "Recall",
    panelOrder: 25,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "recall.auto.maxPending",
    kind: "integer",
    defaultValue: DEFAULT_RECALL_MAX_PENDING,
    min: RECALL_ITEM_LIMIT_RANGE.min,
    max: RECALL_ITEM_LIMIT_RANGE.max,
    label: "Recall pending limit",
    group: "Recall",
    panelOrder: 26,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "recall.auto.maxChars",
    kind: "integer",
    defaultValue: DEFAULT_RECALL_MAX_CHARS,
    min: RECALL_MAX_CHARS_RANGE.min,
    max: RECALL_MAX_CHARS_RANGE.max,
    label: "Recall char budget",
    group: "Recall",
    panelOrder: 27,
    panelKind: "integer",
    validate: validatePositiveInteger,
    defaultUserConfig: true,
  },
  {
    path: "debug.enabled",
    kind: "boolean",
    defaultValue: DEFAULT_DEBUG_ENABLED,
    label: "Debug logging",
    group: "Debug & project",
    panelOrder: 28,
    panelKind: "boolean",
    defaultUserConfig: true,
  },
  {
    path: "debug.path",
    kind: "string",
    defaultValueFactory: ({ dataDir = "" }) => join(dataDir, "debug.log"),
    minLength: 1,
    label: "Debug log path",
    group: "Debug & project",
    panelOrder: 29,
    panelKind: "text",
    optional: true,
    validate: validateNonEmpty,
  },
  {
    path: "writePolicy.global",
    kind: "enum",
    defaultValue: "auto",
    enumValues: WRITE_POLICIES,
    label: "Global write policy",
    group: "Write policy",
    panelOrder: 32,
    panelKind: "enum",
    defaultUserConfig: true,
  },
  {
    path: "writePolicy.domain",
    kind: "enum",
    defaultValue: "auto",
    enumValues: WRITE_POLICIES,
    label: "Domain write policy",
    group: "Write policy",
    panelOrder: 33,
    panelKind: "enum",
    defaultUserConfig: true,
  },
  {
    path: "writePolicy.profile",
    kind: "enum",
    defaultValue: "confirm",
    enumValues: WRITE_POLICIES,
    label: "Profile write policy",
    group: "Write policy",
    panelOrder: 34,
    panelKind: "enum",
    defaultUserConfig: true,
  },
  {
    path: "writePolicy.self",
    kind: "enum",
    enumValues: WRITE_POLICIES,
    label: "Legacy self policy",
    group: "Write policy",
    panelOrder: 35,
    panelKind: "optional-enum",
  },
  {
    path: "writePolicy.project",
    kind: "enum",
    defaultValue: "auto",
    enumValues: WRITE_POLICIES,
    label: "Legacy project policy",
    group: "Write policy",
    panelOrder: 36,
    panelKind: "optional-enum",
  },
  {
    path: "project.key",
    kind: "string",
    label: "Project key",
    group: "Debug & project",
    panelOrder: 30,
    panelKind: "text",
    optional: true,
    validate: validateNonEmpty,
  },
  {
    path: "project.aliases",
    kind: "string-map",
    defaultValue: {},
    label: "Project aliases",
    group: "Debug & project",
    panelOrder: 31,
    panelKind: "open",
    page: "aliases",
    validate: validateNonEmpty,
    defaultUserConfig: true,
  },
  {
    path: "project.aliases.*",
    kind: "string",
    label: "Project alias target",
    group: "Debug & project",
    validate: validateNonEmpty,
  },
];

const FIELD_BY_PATH = new Map(CONFIG_FIELDS.map((field) => [field.path, field]));

/** Look up one catalog field by its dotted path. */
export function configField(path: string): ConfigFieldDefinition {
  const field = FIELD_BY_PATH.get(path);
  if (field === undefined) throw new Error(`Unknown config field: ${path}`);
  return field;
}

/** The allowed values of an enum or enum-item field. */
export function configEnumValues(path: string): readonly string[] {
  const values = configField(path).enumValues;
  if (values === undefined) throw new Error(`Config field has no enum values: ${path}`);
  return values;
}

/** The catalog default of one field, resolving context-dependent defaults. */
export function configDefaultValue<T>(path: string, context: ConfigDefaultContext = {}): T {
  const field = configField(path);
  if (field.defaultValueFactory !== undefined) {
    return field.defaultValueFactory(context) as T;
  }
  return field.defaultValue as T;
}

function cloneDefault(value: unknown): unknown {
  return value !== null && typeof value === "object" ? structuredClone(value) : value;
}

function assignDefaultPath(target: Record<string, unknown>, path: string, value: unknown): void {
  const parts = path.split(".");
  let current = target;
  for (const part of parts.slice(0, -1)) {
    const next = current[part];
    if (typeof next !== "object" || next === null || Array.isArray(next)) {
      current[part] = {};
    }
    current = current[part] as Record<string, unknown>;
  }
  const last = parts.at(-1);
  if (last !== undefined) current[last] = value;
}

/** Build the user config defaults written by `defaultUserConfig()`. */
export function buildDefaultUserConfig(agentDir: string, home: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  const context: ConfigDefaultContext = { agentDir, home };
  for (const field of CONFIG_FIELDS) {
    if (field.defaultUserConfig !== true) continue;
    const raw =
      field.defaultValueFactory !== undefined
        ? field.defaultValueFactory(context)
        : field.defaultValue;
    assignDefaultPath(result, field.path, cloneDefault(raw));
  }
  return result;
}
