import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { BUILT_IN_DOMAINS, type DetectedDomain, detectBuiltInDomains } from "./builtin-domains.js";
import { displayMemoryPath } from "./display-path.js";
import { DETECTOR_OS_VALUES, type DetectorOs } from "./domain-detector.js";
import { detectConfiguredDomains, detectFileDomains } from "./domain-detectors.js";
import { DOMAIN_NAME_PATTERN, isValidDomainName, RESERVED_DOMAIN_NAMES } from "./domain-name.js";
import type { MemoryScope } from "./memory.js";

export type { DetectorOs };
export { DOMAIN_NAME_PATTERN, isValidDomainName, RESERVED_DOMAIN_NAMES };
/** The key this plugin owns inside pi's settings document. */
export const SETTINGS_KEY = "pi-dual-mem";
export const DEFAULT_INDEX_CHAR_LIMIT = 12_000;
export const DEFAULT_INJECTION_CHAR_LIMIT = 30_000;
export const DEFAULT_ENTRY_BODY_CHAR_LIMIT = 4_000;
export const DEFAULT_DESCRIPTION_CHAR_LIMIT = 200;
export const DEFAULT_CURATE_HEURISTICS = true;
export const DEFAULT_CURATE_MAX_PENDING = 5;
export const DEFAULT_CAPTURE_ASSISTANT = false;
export const DEFAULT_CAPTURE_THINKING = false;
export const DEFAULT_CAPTURE_WINDOW = 120;
export const DEFAULT_CAPTURE_TOOL_CALLS_ENABLED = false;
export const DEFAULT_CAPTURE_TOOL_CALLS_PATHS = false;
export const DEFAULT_CAPTURE_TOOL_CALLS_FAILURES = false;
export const DEFAULT_CANDIDATE_SUMMARY_WINDOW = 120;
export const DEFAULT_DEBUG_ENABLED = false;
export const DEFAULT_RECALL_AUTO_ENABLED = false;
export const DEFAULT_RECALL_MAX_CONFIRMED = 0;
export const DEFAULT_RECALL_MAX_PENDING = 2;
export const DEFAULT_RECALL_MAX_CHARS = 1_200;
export const RECALL_ITEM_LIMIT_RANGE = { min: 0, max: 10 } as const;
export const RECALL_MAX_CHARS_RANGE = { min: 200, max: 4_000 } as const;
export const DEFAULT_DREAM_NIGHTLY_AT = "03:00";
export const WRITE_POLICIES = ["auto", "confirm", "off"] as const;

export type WritePolicy = (typeof WRITE_POLICIES)[number];
export type WritePolicyConfig = Readonly<Record<MemoryScope, WritePolicy>>;

export interface CurateConfig {
  readonly heuristics: boolean;
  readonly maxPending: number;
}

/** Grouped T0 capture switches; every switch defaults off (window defaults to 120). */
export interface CaptureToolCallsConfig {
  /** Master switch; when false no tool record is written whatever the sub-switches say. */
  readonly enabled: boolean;
  /** Capture successful tool calls that expose an explicit path. */
  readonly paths: boolean;
  /** Capture failed tool calls (with or without a path) and a short error excerpt. */
  readonly failures: boolean;
}

export interface CaptureConfig {
  readonly assistant: boolean;
  readonly thinking: boolean;
  readonly window: number;
  readonly toolCalls: CaptureToolCallsConfig;
}

export const DREAM_THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

export type DreamThinkingLevel = (typeof DREAM_THINKING_LEVELS)[number];

export interface DreamModelConfig {
  readonly provider: string;
  readonly id: string;
  readonly thinking?: DreamThinkingLevel;
}

export interface DreamNightlyConfig {
  readonly enabled: boolean;
  readonly at: string;
}

export interface DreamSessionEndConfig {
  readonly enabled: boolean;
}

export interface DreamConfig {
  readonly model: DreamModelConfig | null;
  readonly nightly: DreamNightlyConfig;
  readonly sessionEnd: DreamSessionEndConfig;
  readonly candidateSummaryWindow: number;
}
export interface SemanticProviderConfig {
  readonly command: string;
  readonly args?: readonly string[];
}

export interface SemanticConfig {
  readonly provider: SemanticProviderConfig | null;
}

/** Unified debug logging switches; user-level only. */
export interface DebugConfig {
  readonly enabled: boolean;
  /** Absolute log file path; defaults to `<dataDir>/debug.log`. */
  readonly path: string;
}

/** Opt-in automatic recall settings; user-level only and off by default. */
export interface RecallAutoConfig {
  readonly enabled: boolean;
  readonly maxConfirmed: number;
  readonly maxPending: number;
  readonly maxChars: number;
}

export interface RecallConfig {
  readonly auto: RecallAutoConfig;
}

export interface DomainDefinition {
  readonly name: string;
  readonly description?: string;
}

/** A zero-code detector rule in the user config. `os` and `hostname` are ANDed. */
export interface DomainDetectorRule {
  readonly description: string;
  readonly os?: readonly DetectorOs[];
  readonly hostname?: readonly string[];
}

export interface DualMemConfig {
  readonly indexCharLimit: number;
  readonly injectionCharLimit: number;
  readonly entryBodyCharLimit: number;
  readonly descriptionCharLimit: number;
  readonly curate?: CurateConfig;
  readonly capture?: CaptureConfig;
  readonly dream?: DreamConfig;
  readonly semantic?: SemanticConfig;
  readonly recall: RecallConfig;
  readonly debug: DebugConfig;
  readonly dataDir: string;
  readonly writePolicy: WritePolicyConfig;
  readonly projectKey: string | undefined;
  readonly projectAliases: Readonly<Record<string, string>>;
  readonly domainDefinitions: Readonly<Record<string, DomainDefinition>>;
  /** Zero-code detectors evaluated before the user's `*.domain.ts` files. */
  readonly domainDetectors: Readonly<Record<string, DomainDetectorRule>>;
  /** Shared domains active everywhere; the project settings file can replace this list. */
  readonly defaultDomains: readonly string[];
  /** The effective activation list after the project settings replaced defaultDomains. */
  readonly activeDomains: readonly string[];
  /** Domains a built-in detection activated, with the reason the status command shows. */
  readonly detectedDomains: readonly DetectedDomain[];
  /** Human-readable problems found while resolving settings; the defaults stay in force. */
  readonly warnings: readonly string[];
}
/**
 * Resolve the plugin settings once at load. A broken value is reported in
 * `warnings` and falls back to its default; it never stops the plugin from
 * loading, because a config typo must not hide the user's memory.
 */
export function resolveConfig(input: unknown): DualMemConfig {
  const values: Record<string, unknown> = isRecord(input) ? input : {};
  const warnings: string[] = [];

  const limits = resolveConfigGroup(
    values,
    "limits",
    ["index", "injection", "entryBody", "description"],
    warnings,
  );
  const indexCharLimit = resolvePositiveLimit(
    limits.index,
    DEFAULT_INDEX_CHAR_LIMIT,
    "limits.index",
    warnings,
  );
  const injectionCharLimit = resolvePositiveLimit(
    limits.injection,
    DEFAULT_INJECTION_CHAR_LIMIT,
    "limits.injection",
    warnings,
  );
  const entryBodyCharLimit = resolvePositiveLimit(
    limits.entryBody,
    DEFAULT_ENTRY_BODY_CHAR_LIMIT,
    "limits.entryBody",
    warnings,
  );
  const descriptionCharLimit = resolvePositiveLimit(
    limits.description,
    DEFAULT_DESCRIPTION_CHAR_LIMIT,
    "limits.description",
    warnings,
  );
  const dataDir = resolveDataDir(values.dataDir, warnings);
  const writePolicy = resolveWritePolicy(values.writePolicy, warnings);

  const project = resolveConfigGroup(values, "project", ["key", "aliases"], warnings);
  const projectKey = resolveProjectKeySetting(project.key, warnings);
  const projectAliases = resolveProjectAliases(project.aliases, warnings);

  const domains = resolveConfigGroup(
    values,
    "domains",
    ["definitions", "detectors", "defaults", "active"],
    warnings,
  );
  const domainDefinitions = resolveDomainDefinitions(domains.definitions, warnings);
  const domainDetectors = resolveDomainDetectors(domains.detectors, warnings);
  const curate = resolveCurateConfig(values, warnings);
  const dream = resolveDreamConfig(values, warnings);
  const capture = resolveCaptureConfig(values, warnings);
  const semantic = resolveSemanticConfig(values, warnings);
  const recall = resolveRecallConfig(values, warnings);
  const debug = resolveDebugConfig(values, dataDir, warnings);
  const defaultDomains = resolveDomainList(domains.defaults, "domains.defaults", warnings);
  const activeDomains =
    domains.active === undefined
      ? defaultDomains
      : resolveDomainList(domains.active, "domains.active", warnings);

  return {
    indexCharLimit,
    injectionCharLimit,
    entryBodyCharLimit,
    descriptionCharLimit,
    dataDir,
    projectKey,
    writePolicy,
    curate,
    capture,
    dream,
    semantic,
    recall,
    debug,
    projectAliases,
    domainDefinitions,
    domainDetectors,
    defaultDomains,
    activeDomains,
    detectedDomains: [],
    warnings,
  };
}
function resolveDomainDefinitions(
  value: unknown,
  warnings: string[],
): Record<string, DomainDefinition> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "domains.definitions": expected an object mapping domain names to descriptions, got ${describe(value)}; using no domains.`,
    );
    return {};
  }
  const definitions: Record<string, DomainDefinition> = {};
  for (const [name, raw] of Object.entries(value)) {
    if (!isValidDomainName(name)) {
      warnings.push(
        `Invalid pi-dual-mem setting "domains.definitions.${name}": expected a name matching ${DOMAIN_NAME_PATTERN}, not a reserved name (${RESERVED_DOMAIN_NAMES.join(", ")}); ignoring this definition.`,
      );
      continue;
    }
    const description = typeof raw === "string" ? raw.trim() : "";
    if (description === "") {
      warnings.push(
        `Invalid pi-dual-mem setting "domains.definitions.${name}": expected a non-empty description; ignoring this definition.`,
      );
      continue;
    }
    definitions[name] = { name, description };
  }
  return definitions;
}

function resolveDomainDetectors(
  value: unknown,
  warnings: string[],
): Record<string, DomainDetectorRule> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "domains.detectors": expected an object mapping domain names to rules, got ${describe(value)}; using no detector rules.`,
    );
    return {};
  }
  const rules: Record<string, DomainDetectorRule> = {};
  for (const [name, raw] of Object.entries(value)) {
    const key = `domains.detectors.${name}`;
    if (!isValidDomainName(name)) {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}": expected a name matching ${DOMAIN_NAME_PATTERN}, not a reserved name (${RESERVED_DOMAIN_NAMES.join(", ")}); ignoring this rule.`,
      );
      continue;
    }
    if (!isRecord(raw)) {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}": expected an object with description and os or hostname, got ${describe(raw)}; ignoring this rule.`,
      );
      continue;
    }
    const description = typeof raw.description === "string" ? raw.description.trim() : "";
    if (description === "") {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}.description": expected a non-empty description; ignoring this rule.`,
      );
      continue;
    }
    const os = resolveDetectorOs(raw.os, `${key}.os`, warnings);
    if (os === null) continue;
    const hostname = resolveDetectorHostname(raw.hostname, `${key}.hostname`, warnings);
    if (hostname === null) continue;
    if (os === undefined && hostname === undefined) {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}": expected "os" or "hostname"; ignoring this rule.`,
      );
      continue;
    }
    rules[name] = {
      description,
      ...(os === undefined ? {} : { os }),
      ...(hostname === undefined ? {} : { hostname }),
    };
  }
  return rules;
}

/** `undefined` means absent; `null` means invalid and the rule is skipped. */
function resolveDetectorOs(
  value: unknown,
  key: string,
  warnings: string[],
): readonly DetectorOs[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    warnings.push(
      `Invalid pi-dual-mem setting "${key}": expected a non-empty array of ${DETECTOR_OS_VALUES.join(", ")}, got ${describe(value)}; ignoring this rule.`,
    );
    return null;
  }
  const result: DetectorOs[] = [];
  for (const entry of value) {
    if (!isDetectorOs(entry)) {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}" entry: expected ${DETECTOR_OS_VALUES.join(", ")}, got ${describe(entry)}; ignoring this rule.`,
      );
      return null;
    }
    if (!result.includes(entry)) result.push(entry);
  }
  return result;
}

function isDetectorOs(value: unknown): value is DetectorOs {
  return typeof value === "string" && (DETECTOR_OS_VALUES as readonly string[]).includes(value);
}

/** `undefined` means absent; `null` means invalid and the rule is skipped. */
function resolveDetectorHostname(
  value: unknown,
  key: string,
  warnings: string[],
): readonly string[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length === 0) {
    warnings.push(
      `Invalid pi-dual-mem setting "${key}": expected a non-empty array of hostnames, got ${describe(value)}; ignoring this rule.`,
    );
    return null;
  }
  const result: string[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}" entry: expected a non-empty hostname, got ${describe(entry)}; ignoring this rule.`,
      );
      return null;
    }
    const hostname = entry.trim();
    const normalized = hostname.toLowerCase();
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    result.push(hostname);
  }
  return result;
}

/** Resolve a domain activation list: strings only, deduplicated, order kept. */
function resolveDomainList(value: unknown, key: string, warnings: string[]): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "${key}": expected an array of domain names, got ${describe(value)}; using an empty list.`,
    );
    return [];
  }
  const seen = new Set<string>();
  const names: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || entry.trim() === "") {
      warnings.push(
        `Invalid pi-dual-mem setting "${key}" entry: expected a non-empty domain name, got ${describe(entry)}; ignoring it.`,
      );
      continue;
    }
    const name = entry.trim();
    if (seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

function resolvePositiveLimit(
  value: unknown,
  fallback: number,
  key: string,
  warnings: string[],
): number {
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return value;
  warnings.push(
    `Invalid pi-dual-mem setting "${key}": expected a positive integer, got ${describe(value)}; using ${fallback}.`,
  );
  return fallback;
}

function resolveConfigGroup(
  values: Record<string, unknown>,
  key: string,
  fields: readonly string[],
  warnings: string[],
): Record<string, unknown> {
  const raw = values[key];
  if (raw === undefined) return {};
  if (isRecord(raw)) return raw;
  warnings.push(
    `Invalid pi-dual-mem setting "${key}": expected an object with ${fields.join(", ")}, got ${describe(raw)}; using defaults.`,
  );
  return {};
}

function resolveCurateConfig(values: Record<string, unknown>, warnings: string[]): CurateConfig {
  const curate = resolveConfigGroup(values, "curate", ["heuristics", "maxPending"], warnings);
  let heuristics = DEFAULT_CURATE_HEURISTICS;
  const rawHeuristics = curate.heuristics;
  if (rawHeuristics !== undefined) {
    if (typeof rawHeuristics === "boolean") heuristics = rawHeuristics;
    else {
      warnings.push(
        `Invalid pi-dual-mem setting "curate.heuristics": expected a boolean, got ${describe(rawHeuristics)}; using ${DEFAULT_CURATE_HEURISTICS}.`,
      );
    }
  }
  const maxPending = resolvePositiveLimit(
    curate.maxPending,
    DEFAULT_CURATE_MAX_PENDING,
    "curate.maxPending",
    warnings,
  );
  return { heuristics, maxPending };
}

/** Read one boolean field of an object, warning and falling back on a non-boolean. */
function resolveConfigBool(
  source: Record<string, unknown>,
  field: string,
  key: string,
  fallback: boolean,
  warnings: string[],
): boolean {
  const raw = source[field];
  if (raw === undefined) return fallback;
  if (typeof raw === "boolean") return raw;
  warnings.push(
    `Invalid pi-dual-mem setting "${key}": expected a boolean, got ${describe(raw)}; using ${fallback}.`,
  );
  return fallback;
}

/**
 * Read the grouped `capture` object. It is user-level only and strict: the old
 * flat `capture.*` keys are not read, so a leftover flat key simply has no
 * effect (the schema rejects it).
 */
function resolveCaptureConfig(values: Record<string, unknown>, warnings: string[]): CaptureConfig {
  const raw = values.capture;
  let capture: Record<string, unknown> = {};
  if (raw !== undefined) {
    if (isRecord(raw)) capture = raw;
    else {
      warnings.push(
        `Invalid pi-dual-mem setting "capture": expected an object with assistant, thinking, window and toolCalls, got ${describe(raw)}; using defaults.`,
      );
    }
  }
  const rawToolCalls = capture.toolCalls;
  let toolCalls: Record<string, unknown> = {};
  if (rawToolCalls !== undefined) {
    if (isRecord(rawToolCalls)) toolCalls = rawToolCalls;
    else {
      warnings.push(
        `Invalid pi-dual-mem setting "capture.toolCalls": expected an object with enabled, paths and failures, got ${describe(rawToolCalls)}; using defaults.`,
      );
    }
  }
  return {
    assistant: resolveConfigBool(
      capture,
      "assistant",
      "capture.assistant",
      DEFAULT_CAPTURE_ASSISTANT,
      warnings,
    ),
    thinking: resolveConfigBool(
      capture,
      "thinking",
      "capture.thinking",
      DEFAULT_CAPTURE_THINKING,
      warnings,
    ),
    window: resolvePositiveLimit(
      capture.window,
      DEFAULT_CAPTURE_WINDOW,
      "capture.window",
      warnings,
    ),
    toolCalls: {
      enabled: resolveConfigBool(
        toolCalls,
        "enabled",
        "capture.toolCalls.enabled",
        DEFAULT_CAPTURE_TOOL_CALLS_ENABLED,
        warnings,
      ),
      paths: resolveConfigBool(
        toolCalls,
        "paths",
        "capture.toolCalls.paths",
        DEFAULT_CAPTURE_TOOL_CALLS_PATHS,
        warnings,
      ),
      failures: resolveConfigBool(
        toolCalls,
        "failures",
        "capture.toolCalls.failures",
        DEFAULT_CAPTURE_TOOL_CALLS_FAILURES,
        warnings,
      ),
    },
  };
}

function resolveDreamConfig(values: Record<string, unknown>, warnings: string[]): DreamConfig {
  const dream = resolveConfigGroup(
    values,
    "dream",
    ["model", "nightly", "sessionEnd", "candidateSummaryWindow"],
    warnings,
  );
  const model = resolveDreamModel(dream, warnings);
  let nightly = resolveDreamNightly(dream, warnings);
  let sessionEnd = resolveDreamSessionEnd(dream, warnings);
  const candidateSummaryWindow = resolvePositiveLimit(
    dream.candidateSummaryWindow,
    DEFAULT_CANDIDATE_SUMMARY_WINDOW,
    "dream.candidateSummaryWindow",
    warnings,
  );
  if (model === null) {
    if (nightly.enabled) {
      warnings.push(
        'pi-dual-mem setting "dream.nightly" requires a valid "dream.model"; nightly dreaming is disabled.',
      );
      nightly = { ...nightly, enabled: false };
    }
    if (sessionEnd.enabled) {
      warnings.push(
        'pi-dual-mem setting "dream.sessionEnd" requires a valid "dream.model"; session-end dreaming is disabled.',
      );
      sessionEnd = { ...sessionEnd, enabled: false };
    }
  }
  return { model, nightly, sessionEnd, candidateSummaryWindow };
}

function resolveDreamSessionEnd(
  dream: Record<string, unknown>,
  warnings: string[],
): DreamSessionEndConfig {
  const fallback: DreamSessionEndConfig = { enabled: false };
  const value = dream.sessionEnd;
  if (value === undefined) return fallback;
  if (
    !isRecord(value) ||
    Object.keys(value).some((key) => key !== "enabled") ||
    (value.enabled !== undefined && typeof value.enabled !== "boolean")
  ) {
    warnings.push(
      `Invalid pi-dual-mem setting "dream.sessionEnd": expected an object with optional "enabled" boolean, got ${describe(value)}; session-end dreaming is disabled.`,
    );
    return fallback;
  }
  return { enabled: value.enabled ?? false };
}

function resolveDreamModel(
  dream: Record<string, unknown>,
  warnings: string[],
): DreamModelConfig | null {
  const value = dream.model;
  if (value === undefined || value === null) return null;
  const thinkingRaw = isRecord(value) ? value.thinking : undefined;
  const thinking =
    typeof thinkingRaw === "string" &&
    (DREAM_THINKING_LEVELS as readonly string[]).includes(thinkingRaw)
      ? (thinkingRaw as DreamThinkingLevel)
      : undefined;
  if (
    isRecord(value) &&
    typeof value.provider === "string" &&
    value.provider.trim() !== "" &&
    typeof value.id === "string" &&
    value.id.trim() !== "" &&
    (thinkingRaw === undefined || thinking !== undefined) &&
    Object.keys(value).every((key) => key === "provider" || key === "id" || key === "thinking")
  ) {
    return {
      provider: value.provider.trim(),
      id: value.id.trim(),
      ...(thinking === undefined ? {} : { thinking }),
    };
  }
  warnings.push(
    `Invalid pi-dual-mem setting "dream.model": expected null or an object with non-empty "provider" and "id" strings and optional "thinking" (${DREAM_THINKING_LEVELS.join(", ")}), got ${describe(value)}; using null.`,
  );
  return null;
}

function resolveDreamNightly(
  dream: Record<string, unknown>,
  warnings: string[],
): DreamNightlyConfig {
  const fallback: DreamNightlyConfig = { enabled: false, at: DEFAULT_DREAM_NIGHTLY_AT };
  const value = dream.nightly;
  if (value === undefined) return fallback;
  if (!isRecord(value) || Object.keys(value).some((key) => key !== "enabled" && key !== "at")) {
    warnings.push(
      `Invalid pi-dual-mem setting "dream.nightly": expected an object with optional "enabled" boolean and "at" HH:MM string, got ${describe(value)}; nightly dreaming is disabled.`,
    );
    return fallback;
  }
  const enabled = value.enabled === undefined ? false : value.enabled;
  const at = value.at === undefined ? DEFAULT_DREAM_NIGHTLY_AT : value.at;
  if (typeof enabled !== "boolean" || typeof at !== "string" || !isValidNightlyAt(at)) {
    warnings.push(
      `Invalid pi-dual-mem setting "dream.nightly": expected an object with optional "enabled" boolean and "at" HH:MM string, got ${describe(value)}; nightly dreaming is disabled.`,
    );
    return fallback;
  }
  return { enabled, at };
}

function isValidNightlyAt(value: string): boolean {
  return /^([01]\d|2[0-3]):([0-5]\d)$/.test(value);
}

function resolveSemanticConfig(
  values: Record<string, unknown>,
  warnings: string[],
): SemanticConfig {
  const semantic = resolveConfigGroup(values, "semantic", ["provider"], warnings);
  const value = semantic.provider;
  if (value === undefined || value === null) return { provider: null };
  if (
    !isRecord(value) ||
    typeof value.command !== "string" ||
    value.command.trim() === "" ||
    Object.keys(value).some((key) => key !== "command" && key !== "args") ||
    (value.args !== undefined &&
      (!Array.isArray(value.args) || value.args.some((arg) => typeof arg !== "string")))
  ) {
    warnings.push(
      `Invalid pi-dual-mem setting "semantic.provider": expected null or an object with a non-empty "command" string and an optional "args" string array, got ${describe(value)}; using null.`,
    );
    return { provider: null };
  }
  const args = value.args as readonly string[] | undefined;
  return {
    provider: {
      command: value.command.trim(),
      ...(args === undefined ? {} : { args: [...args] }),
    },
  };
}
function resolveRecallConfig(values: Record<string, unknown>, warnings: string[]): RecallConfig {
  const fallback: RecallConfig = {
    auto: {
      enabled: DEFAULT_RECALL_AUTO_ENABLED,
      maxConfirmed: DEFAULT_RECALL_MAX_CONFIRMED,
      maxPending: DEFAULT_RECALL_MAX_PENDING,
      maxChars: DEFAULT_RECALL_MAX_CHARS,
    },
  };
  const raw = values.recall;
  if (raw === undefined) return fallback;
  if (!isRecord(raw)) {
    warnings.push(
      `Invalid pi-dual-mem setting "recall": expected an object with auto, got ${describe(raw)}; using defaults.`,
    );
    return fallback;
  }
  const rawAuto = raw.auto;
  if (rawAuto === undefined) return fallback;
  if (!isRecord(rawAuto)) {
    warnings.push(
      `Invalid pi-dual-mem setting "recall.auto": expected an object with enabled, maxConfirmed, maxPending and maxChars, got ${describe(rawAuto)}; using defaults.`,
    );
    return fallback;
  }
  return {
    auto: {
      enabled: resolveConfigBool(
        rawAuto,
        "enabled",
        "recall.auto.enabled",
        DEFAULT_RECALL_AUTO_ENABLED,
        warnings,
      ),
      maxConfirmed: resolveBoundedInteger(
        rawAuto.maxConfirmed,
        DEFAULT_RECALL_MAX_CONFIRMED,
        RECALL_ITEM_LIMIT_RANGE.min,
        RECALL_ITEM_LIMIT_RANGE.max,
        "recall.auto.maxConfirmed",
        warnings,
      ),
      maxPending: resolveBoundedInteger(
        rawAuto.maxPending,
        DEFAULT_RECALL_MAX_PENDING,
        RECALL_ITEM_LIMIT_RANGE.min,
        RECALL_ITEM_LIMIT_RANGE.max,
        "recall.auto.maxPending",
        warnings,
      ),
      maxChars: resolveBoundedInteger(
        rawAuto.maxChars,
        DEFAULT_RECALL_MAX_CHARS,
        RECALL_MAX_CHARS_RANGE.min,
        RECALL_MAX_CHARS_RANGE.max,
        "recall.auto.maxChars",
        warnings,
      ),
    },
  };
}

function resolveBoundedInteger(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
  key: string,
  warnings: string[],
): number {
  if (value === undefined) return fallback;
  if (typeof value === "number" && Number.isInteger(value) && value >= min && value <= max) {
    return value;
  }
  warnings.push(
    `Invalid pi-dual-mem setting "${key}": expected an integer from ${min} to ${max}, got ${describe(value)}; using ${fallback}.`,
  );
  return fallback;
}

function resolveDebugConfig(
  values: Record<string, unknown>,
  dataDir: string,
  warnings: string[],
): DebugConfig {
  const debug = resolveConfigGroup(values, "debug", ["enabled", "path"], warnings);
  const enabled = resolveConfigBool(
    debug,
    "enabled",
    "debug.enabled",
    DEFAULT_DEBUG_ENABLED,
    warnings,
  );
  const path = resolveDebugPath(debug.path, join(dataDir, "debug.log"), warnings);
  return { enabled, path };
}

/** `undefined` uses the fallback; any other value must be a non-empty path with `~` expansion. */
function resolveDebugPath(value: unknown, fallback: string, warnings: string[]): string {
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.trim() === "") {
    warnings.push(
      `Invalid pi-dual-mem setting "debug.path": expected a non-empty path, got ${describe(value)}; using ${fallback}.`,
    );
    return fallback;
  }
  return resolve(expandHome(value.trim()));
}
function resolveWritePolicy(value: unknown, warnings: string[]): WritePolicyConfig {
  const result: Record<MemoryScope, WritePolicy> = {
    global: "auto",
    domain: "auto",
    profile: "confirm",
    project: "auto",
  };
  if (value === undefined) return result;
  if (!isRecord(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "writePolicy": expected an object with global/domain/profile values, got ${describe(value)}; using defaults.`,
    );
    return result;
  }
  // `self` and `project` are the v1.1 names for the domain library; they still apply.
  for (const [key, scope] of [
    ["global", "global"],
    ["domain", "domain"],
    ["profile", "profile"],
    ["self", "domain"],
    ["project", "domain"],
  ] as const) {
    const policy = value[key];
    if (policy === undefined) continue;
    if (isWritePolicy(policy)) {
      result[scope] = policy;
    } else {
      warnings.push(
        `Invalid pi-dual-mem setting "writePolicy.${key}": expected auto, confirm, or off, got ${describe(policy)}; using ${result[scope]}.`,
      );
    }
  }
  return result;
}

function isWritePolicy(value: unknown): value is WritePolicy {
  return typeof value === "string" && (WRITE_POLICIES as readonly string[]).includes(value);
}

function resolveProjectKeySetting(value: unknown, warnings: string[]): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    warnings.push(
      `Invalid pi-dual-mem setting "project.key": expected a non-empty string, got ${describe(value)}; using the derived key.`,
    );
    return undefined;
  }
  return value.trim();
}

function resolveProjectAliases(value: unknown, warnings: string[]): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "project.aliases": expected an object mapping keys to keys, got ${describe(value)}; using no aliases.`,
    );
    return {};
  }
  const aliases: Record<string, string> = {};
  for (const [alias, target] of Object.entries(value)) {
    if (alias.trim() === "" || typeof target !== "string" || target.trim() === "") {
      warnings.push(
        `Invalid pi-dual-mem setting "project.aliases.${alias}": expected a non-empty target key; ignoring this alias.`,
      );
      continue;
    }
    aliases[alias] = target.trim();
  }
  return aliases;
}

function resolveDataDir(value: unknown, warnings: string[]): string {
  const fallback = join(getAgentDir(), "dual-mem");
  if (value === undefined) return fallback;
  if (typeof value !== "string" || value.trim() === "") {
    warnings.push(
      `Invalid pi-dual-mem setting "dataDir": expected a non-empty path, got ${describe(value)}; using ${fallback}.`,
    );
    return fallback;
  }
  return resolve(expandHome(value.trim()));
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/") || path.startsWith("~\\")) return join(homedir(), path.slice(2));
  return path;
}

function describe(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return String(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The config file this plugin owns, in the pi agent directory and in a project. */
export const CONFIG_FILE_NAME = "pi-dual-mem.json";
/** JSON Schema shipped with the package; written into the file's `$schema`. */
export const SCHEMA_URL =
  "https://raw.githubusercontent.com/mystery4f/pi-dual-mem/main/pi-dual-mem.schema.json";
/** Project-relative location of the project config file. */
export const PROJECT_CONFIG_FILE = join(".pi", CONFIG_FILE_NAME);
/**
 * The only top-level keys a project config may set. Inside them a project may
 * only set `domains.active` and `writePolicy`: definitions, limits and
 * detectors are user-level, so a checkout cannot silently redefine memory.
 */
export const PROJECT_CONFIG_KEYS: readonly string[] = ["domains", "writePolicy"];

export interface LoadConfigInput {
  /** pi agent directory; without it no user config file is read. */
  readonly agentDir?: string;
  /** Project root; without it no project config file is read. */
  readonly cwd?: string;
  /** Do not create files or directories while loading (used by read-only doctor). */
  readonly readOnly?: boolean;
}

/** The user config file path inside a pi agent directory. */
export function userConfigPath(agentDir: string): string {
  return join(agentDir, CONFIG_FILE_NAME);
}
/** The project config file path for a project root. */
export function projectConfigPath(cwd: string): string {
  return join(cwd, PROJECT_CONFIG_FILE);
}

/**
 * Default values a user config file can spell out, keyed as in the file.
 * `$schema` and `project.key` are intentionally absent: the writer adds the
 * schema pointer first, and the project key stays derived unless set by hand.
 */
export function defaultUserConfig(
  agentDir: string,
  home: string = homedir(),
): Record<string, unknown> {
  return {
    dataDir: displayMemoryPath(join(agentDir, "dual-mem"), home),
    limits: {
      index: DEFAULT_INDEX_CHAR_LIMIT,
      injection: DEFAULT_INJECTION_CHAR_LIMIT,
      entryBody: DEFAULT_ENTRY_BODY_CHAR_LIMIT,
      description: DEFAULT_DESCRIPTION_CHAR_LIMIT,
    },
    domains: {
      definitions: {},
      detectors: {},
      defaults: [],
      active: [],
    },
    curate: {
      heuristics: DEFAULT_CURATE_HEURISTICS,
      maxPending: DEFAULT_CURATE_MAX_PENDING,
    },
    capture: {
      assistant: DEFAULT_CAPTURE_ASSISTANT,
      thinking: DEFAULT_CAPTURE_THINKING,
      window: DEFAULT_CAPTURE_WINDOW,
      toolCalls: {
        enabled: DEFAULT_CAPTURE_TOOL_CALLS_ENABLED,
        paths: DEFAULT_CAPTURE_TOOL_CALLS_PATHS,
        failures: DEFAULT_CAPTURE_TOOL_CALLS_FAILURES,
      },
    },
    dream: {
      model: null,
      nightly: { enabled: false, at: DEFAULT_DREAM_NIGHTLY_AT },
      sessionEnd: { enabled: false },
      candidateSummaryWindow: DEFAULT_CANDIDATE_SUMMARY_WINDOW,
    },
    semantic: { provider: null },
    recall: {
      auto: {
        enabled: DEFAULT_RECALL_AUTO_ENABLED,
        maxConfirmed: DEFAULT_RECALL_MAX_CONFIRMED,
        maxPending: DEFAULT_RECALL_MAX_PENDING,
        maxChars: DEFAULT_RECALL_MAX_CHARS,
      },
    },
    debug: { enabled: DEFAULT_DEBUG_ENABLED },
    writePolicy: { global: "auto", domain: "auto", profile: "confirm" },
    project: { aliases: {} },
  };
}

/**
 * Load the config from the two files the plugin owns: `<agentDir>/pi-dual-mem.json`
 * and `<cwd>/.pi/pi-dual-mem.json`. The project file overrides user-level keys;
 * arrays replace wholesale. A missing file is normal, a broken one is reported
 * in `warnings` and treated as absent. `settings.json` is never read.
 */
export function loadConfig(input: LoadConfigInput = {}): DualMemConfig {
  const warnings: string[] = [];
  const userValues =
    input.agentDir === undefined
      ? {}
      : readConfigObject(userConfigPath(input.agentDir), "user config file", warnings);
  let values: Record<string, unknown> = userValues;
  if (input.cwd !== undefined) {
    const projectPath = projectConfigPath(input.cwd);
    const projectValues = readConfigObject(projectPath, "project config file", warnings);
    const ignored = Object.keys(projectValues).filter(
      (key) => key !== "$schema" && !PROJECT_CONFIG_KEYS.includes(key),
    );
    if (ignored.length > 0) {
      warnings.push(
        `${projectPath} sets ${ignored.map((key) => `"${key}"`).join(", ")}; a project config may only set ${PROJECT_CONFIG_KEYS.map((key) => `"${key}"`).join(" and ")}, so the rest is ignored.`,
      );
      for (const key of ignored) delete projectValues[key];
    }
    values = mergeProjectConfig(userValues, projectValues, projectPath, warnings);
  }
  const seeded =
    values.dataDir === undefined && input.agentDir !== undefined
      ? { dataDir: join(input.agentDir, "dual-mem"), ...values }
      : values;
  const config = resolveConfig(seeded);
  const detected = [
    ...detectBuiltInDomains({ cwd: input.cwd, agentDir: input.agentDir }),
    ...detectConfiguredDomains(config.domainDetectors),
    ...detectFileDomains(input.agentDir, warnings, { createDirectory: input.readOnly !== true }),
  ];
  const applied = withDetectedDomains(config, detected);
  if (warnings.length === 0) return applied;
  return { ...applied, warnings: [...warnings, ...applied.warnings] };
}

function mergeProjectConfig(
  userValues: Record<string, unknown>,
  projectValues: Record<string, unknown>,
  projectPath: string,
  warnings: string[],
): Record<string, unknown> {
  const values: Record<string, unknown> = { ...userValues };
  if (projectValues.writePolicy !== undefined) values.writePolicy = projectValues.writePolicy;
  if (projectValues.domains !== undefined) {
    const rawDomains = projectValues.domains;
    if (!isRecord(rawDomains)) {
      warnings.push(
        `${projectPath} sets "domains" to ${describe(rawDomains)}; a project config may only set "domains.active" and "writePolicy", so the project domains setting is ignored.`,
      );
    } else {
      const extraKeys = Object.keys(rawDomains).filter((key) => key !== "active");
      if (extraKeys.length > 0) {
        warnings.push(
          `${projectPath} sets ${extraKeys.map((key) => `"domains.${key}"`).join(", ")}; a project config may only set "domains.active" and "writePolicy", so those keys are ignored.`,
        );
      }
      if (rawDomains.active !== undefined) {
        const userDomains = isRecord(userValues.domains) ? { ...userValues.domains } : {};
        values.domains = { ...userDomains, active: rawDomains.active };
      }
    }
  }
  return values;
}

/**
 * Seed the built-in definitions, seed detector descriptions, and append every
 * detected domain to the activation list. Explicit entries keep their order
 * (it is the injection order); detected ones go last, so a project list is
 * never silently reordered. A user `domains.definitions` entry always wins over
 * a detector description for the same name.
 */
function withDetectedDomains(
  config: DualMemConfig,
  detected: readonly DetectedDomain[],
): DualMemConfig {
  const definitions: Record<string, DomainDefinition> = {};
  for (const domain of BUILT_IN_DOMAINS) {
    definitions[domain.name] = { name: domain.name, description: domain.description };
  }
  for (const domain of detected) {
    if (domain.description !== undefined) {
      definitions[domain.name] = { name: domain.name, description: domain.description };
    }
  }
  for (const [name, definition] of Object.entries(config.domainDefinitions)) {
    definitions[name] = definition;
  }
  const activeDomains = [...config.activeDomains];
  for (const domain of detected) {
    if (!activeDomains.includes(domain.name)) activeDomains.push(domain.name);
  }
  return { ...config, domainDefinitions: definitions, activeDomains, detectedDomains: detected };
}

/**
 * One warning when pi's settings document still carries the old `pi-dual-mem`
 * key; the key is ignored now and the message says where the config moved.
 */
export function legacySettingsWarning(settings: unknown): string | undefined {
  if (!isRecord(settings) || !Object.hasOwn(settings, SETTINGS_KEY)) return undefined;
  return `The "pi-dual-mem" key in settings.json is no longer read; move its contents into ${CONFIG_FILE_NAME} in the pi agent directory (or .pi/${CONFIG_FILE_NAME} in a project, for "domains.active" and "writePolicy" only).`;
}

function readConfigObject(
  filePath: string,
  label: string,
  warnings: string[],
): Record<string, unknown> {
  let raw: string;
  try {
    raw = readFileSync(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    warnings.push(
      `Could not read ${label} ${filePath} (${error instanceof Error ? error.message : String(error)}); using defaults.`,
    );
    return {};
  }
  if (raw.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    warnings.push(
      `Could not parse ${label} ${filePath} (${error instanceof Error ? error.message : String(error)}); using defaults.`,
    );
    return {};
  }
  if (!isRecord(parsed)) {
    warnings.push(`${label} ${filePath} is not a JSON object; using defaults.`);
    return {};
  }
  return parsed;
}
