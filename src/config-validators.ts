/**
 * Field-level validators and runtime enums shared by the config resolver,
 * panel adapter and schema validation. Generic schema metadata lives in
 * `pi-dual-mem.schema.json`; dual-mem business validation lives here.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { isValidDomainName } from "./domain-name.js";

export const WRITE_POLICIES = ["auto", "confirm", "off"] as const;
export const DREAM_THINKING_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max"] as const;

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
