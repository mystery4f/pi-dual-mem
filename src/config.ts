import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { MemoryScope } from "./memory.js";

/** The key this plugin owns inside pi's settings document. */
export const SETTINGS_KEY = "pi-dual-mem";
export const DEFAULT_GLOBAL_CHAR_LIMIT = 8_000;
export const DEFAULT_PROJECT_CHAR_LIMIT = 12_000;
export const WRITE_POLICIES = ["auto", "confirm", "off"] as const;

export type WritePolicy = (typeof WRITE_POLICIES)[number];
export type WritePolicyConfig = Readonly<Record<MemoryScope, WritePolicy>>;

export interface DualMemConfig {
  readonly globalCharLimit: number;
  readonly projectCharLimit: number;
  readonly dataDir: string;
  readonly writePolicy: WritePolicyConfig;
  readonly projectKey: string | undefined;
  readonly projectAliases: Readonly<Record<string, string>>;
  /** Human-readable problems found while resolving settings; the defaults stay in force. */
  readonly warnings: readonly string[];
}
/**
 * Resolve the plugin settings once at load. A broken value is reported in
 * `warnings` and falls back to its default; it never stops the plugin from
 * loading, because a config typo must not hide the user's memory.
 */
export function loadConfig(settings: unknown): DualMemConfig {
  const section = isRecord(settings) ? settings[SETTINGS_KEY] : undefined;
  const values = isRecord(section) ? section : {};
  const warnings: string[] = [];

  const globalCharLimit = resolvePositiveLimit(
    values.globalCharLimit,
    DEFAULT_GLOBAL_CHAR_LIMIT,
    "globalCharLimit",
    warnings,
  );
  const projectCharLimit = resolvePositiveLimit(
    values.projectCharLimit,
    DEFAULT_PROJECT_CHAR_LIMIT,
    "projectCharLimit",
    warnings,
  );
  const dataDir = resolveDataDir(values.dataDir, warnings);
  const writePolicy = resolveWritePolicy(values.writePolicy, warnings);
  const projectKey = resolveProjectKeySetting(values.projectKey, warnings);
  const projectAliases = resolveProjectAliases(values.projectAliases, warnings);

  return {
    globalCharLimit,
    projectCharLimit,
    dataDir,
    writePolicy,
    projectKey,
    projectAliases,
    warnings,
  };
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
function resolveWritePolicy(value: unknown, warnings: string[]): WritePolicyConfig {
  const result: Record<MemoryScope, WritePolicy> = { global: "auto", project: "auto" };
  if (value === undefined) return result;
  if (!isRecord(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "writePolicy": expected an object with global/project values, got ${describe(value)}; using auto for both scopes.`,
    );
    return result;
  }
  for (const scope of ["global", "project"] as const) {
    const policy = value[scope];
    if (policy === undefined) continue;
    if (isWritePolicy(policy)) {
      result[scope] = policy;
    } else {
      warnings.push(
        `Invalid pi-dual-mem setting "writePolicy.${scope}": expected auto, confirm, or off, got ${describe(policy)}; using auto.`,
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
      `Invalid pi-dual-mem setting "projectKey": expected a non-empty string, got ${describe(value)}; using the derived key.`,
    );
    return undefined;
  }
  return value.trim();
}

function resolveProjectAliases(value: unknown, warnings: string[]): Record<string, string> {
  if (value === undefined) return {};
  if (!isRecord(value)) {
    warnings.push(
      `Invalid pi-dual-mem setting "projectAliases": expected an object mapping keys to keys, got ${describe(value)}; using no aliases.`,
    );
    return {};
  }
  const aliases: Record<string, string> = {};
  for (const [alias, target] of Object.entries(value)) {
    if (alias.trim() === "" || typeof target !== "string" || target.trim() === "") {
      warnings.push(
        `Invalid pi-dual-mem setting "projectAliases.${alias}": expected a non-empty target key; ignoring this alias.`,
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
