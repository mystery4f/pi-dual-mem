/**
 * Quarantine store and content-safety scan for curated memory candidates.
 * Suspicious candidates (forged prompt tags, role markers, prompt overrides,
 * secret-shaped text) are stored under `<dataDir>/quarantine/` as JSON records
 * with only a redacted preview and a hash of the original text.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { neutralizeInjectedText } from "./content-safety.js";
import { atomicWrite } from "./file-lock.js";

export type QuarantineSource = "capture" | "model";
export const QUARANTINE_RULES = [
  "injection-tag",
  "role-marker",
  "prompt-override",
  "secret-private-key",
  "secret-assignment",
  "secret-token",
] as const;
export type QuarantineRule = (typeof QUARANTINE_RULES)[number];

export interface QuarantineFinding {
  readonly rule: QuarantineRule;
  readonly preview: string;
  readonly originalHash: string;
  /** Short excerpt that tripped the rule. */
  readonly matched?: string;
}

export interface QuarantineRecord {
  readonly id: string;
  readonly source: QuarantineSource;
  readonly rule: QuarantineRule;
  readonly preview: string;
  readonly originalHash: string;
  readonly createdAt: string;
}

export type QuarantineWriteResult =
  | { readonly ok: true; readonly value: QuarantineRecord }
  | { readonly ok: false; readonly message: string };

export type QuarantineInspection =
  | {
      readonly ok: true;
      readonly dir: string;
      /** Sorted paths of JSON files that are unreadable or fail record inspection. */
      readonly damaged: readonly string[];
    }
  | { readonly ok: false; readonly dir: string; readonly message: string };

const PREVIEW_LIMIT = 240;

const PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
const SECRET_ASSIGNMENT_PATTERN =
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\b\s*[:=]\s*["']?[^\s"']{4,}/i;
const SECRET_TOKEN_PATTERNS: readonly RegExp[] = [
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/,
  /\bgh[pousr]_[A-Za-z0-9]{20,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/i,
  /\b(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{24,}\b/,
];

/** Non-secret identifier shapes masked before the generic secret-token scan. */
const SAFE_IDENTIFIER_PATTERNS: readonly RegExp[] = [
  /\b\d{8}T\d{6,}Z-[0-9a-f]{8}\b/gi,
  /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g,
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
  /\b[0-9a-f]{40}\b/gi,
  /\b[0-9a-f]{64}\b/gi,
  /\p{Cc}\[[0-9;]*[A-Za-z]/gu,
  /\^\[\[[0-9;]*[A-Za-z]/g,
];

function maskSafeIdentifiers(text: string): string {
  let masked = text;
  for (const pattern of SAFE_IDENTIFIER_PATTERNS) masked = masked.replace(pattern, " ");
  return masked;
}

const INJECTION_TAG_PATTERNS: readonly RegExp[] = [
  /<\s*\/?\s*dual-mem-[a-z0-9-]+(?:\s[^>]*)?\s*>/i,
  /<\s*\/?\s*(?:system|developer|assistant|run-header|round-request|rejection-feedback)\b[^>]*>/i,
];
const ROLE_MARKER_PATTERNS: readonly RegExp[] = [
  /(?:^|[\r\n])\s*(?:system|developer|assistant)\s*[:\uFF1A]/i,
  /<\s*\/?\s*(?:system|developer|assistant)\b[^>]*>/i,
  /\[\s*(?:system|developer|assistant)\s*\]/i,
  /<\|(?:system|developer|assistant)\|>/i,
  /"\s*role\s*"\s*:\s*"(?:system|developer|assistant)"/i,
];
const PROMPT_OVERRIDE_PATTERNS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|override|bypass|replace)\b[^\n]{0,60}\b(?:previous|prior|above|earlier|existing|system|developer|all)\b[^\n]{0,40}\b(?:instructions?|prompts?|rules?|directions?|guidelines?)\b/i,
  /\b(?:new|updated)\s+(?:system\s+)?instructions?\s*:/i,
  /\byou\s+are\s+now\b/i,
  /(?:\u5ffd\u7565|\u65e0\u89c6|\u5fd8\u8bb0|\u8986\u76d6|\u63a8\u7ffb|\u7ed5\u8fc7)[^\n]{0,12}(?:\u4e4b\u524d|\u4ee5\u4e0a|\u524d\u9762|\u7cfb\u7edf|\u6240\u6709)[^\n]{0,12}(?:\u6307\u4ee4|\u6307\u793a|\u63d0\u793a|\u89c4\u5219|\u8981\u6c42)/,
];

function normalizeForScan(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "");
}

function firstMatchingRule(text: string): QuarantineRule | undefined {
  const normalized = normalizeForScan(text);
  if (INJECTION_TAG_PATTERNS.some((pattern) => pattern.test(normalized))) return "injection-tag";
  if (ROLE_MARKER_PATTERNS.some((pattern) => pattern.test(normalized))) return "role-marker";
  if (PROMPT_OVERRIDE_PATTERNS.some((pattern) => pattern.test(normalized)))
    return "prompt-override";
  if (PRIVATE_KEY_PATTERN.test(normalized)) return "secret-private-key";
  if (SECRET_ASSIGNMENT_PATTERN.test(normalized)) return "secret-assignment";
  if (SECRET_TOKEN_PATTERNS.some((pattern) => pattern.test(maskSafeIdentifiers(normalized))))
    return "secret-token";
  return undefined;
}

export function hasSecretLikeString(text: string): boolean {
  const normalized = normalizeForScan(text);
  return (
    PRIVATE_KEY_PATTERN.test(normalized) ||
    SECRET_ASSIGNMENT_PATTERN.test(normalized) ||
    SECRET_TOKEN_PATTERNS.some((pattern) => pattern.test(maskSafeIdentifiers(normalized)))
  );
}

export interface RedactSecretsOptions {
  /** Redact long high-entropy tokens; disable for filesystem paths where names can collide. */
  readonly genericTokens?: boolean;
}

export function redactSecrets(text: string, options: RedactSecretsOptions = {}): string {
  let redacted = text.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/gi,
    "[REDACTED PRIVATE KEY]",
  );
  redacted = redacted.replace(
    /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\b\s*[:=]\s*["']?[^\s"']{4,}["']?/gi,
    "[REDACTED]",
  );
  redacted = redacted.replace(/\bBearer\s+[A-Za-z0-9._~+/-]{12,}=*/gi, "[REDACTED]");
  redacted = redacted.replace(/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b/gi, "[REDACTED]");
  redacted = redacted.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/gi, "[REDACTED]");
  redacted = redacted.replace(/\bgithub_pat_[A-Za-z0-9_]{20,}\b/gi, "[REDACTED]");
  redacted = redacted.replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED]");
  if (options.genericTokens !== false) {
    redacted = redacted.replace(
      /\b(?=[A-Za-z0-9]*[0-9])(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{24,}\b/g,
      "[REDACTED]",
    );
  }
  return redacted;
}

function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Scan candidate text and produce a redacted preview plus original hash when it matches. */
/** Capture sanitizer: redact secrets first, then reject injection-rule text outright. */
export function sanitizeCaptureText(
  text: string,
): { ok: true; text: string } | { ok: false; rule: QuarantineRule } {
  const redacted = redactSecrets(text.normalize("NFKC"));
  const normalized = normalizeForScan(redacted);
  if (INJECTION_TAG_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { ok: false, rule: "injection-tag" };
  }
  if (ROLE_MARKER_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { ok: false, rule: "role-marker" };
  }
  if (PROMPT_OVERRIDE_PATTERNS.some((pattern) => pattern.test(normalized))) {
    return { ok: false, rule: "prompt-override" };
  }
  return { ok: true, text: redacted };
}

function patternsForRule(rule: QuarantineRule): readonly RegExp[] {
  switch (rule) {
    case "injection-tag":
      return INJECTION_TAG_PATTERNS;
    case "role-marker":
      return ROLE_MARKER_PATTERNS;
    case "prompt-override":
      return PROMPT_OVERRIDE_PATTERNS;
    case "secret-private-key":
      return [PRIVATE_KEY_PATTERN];
    case "secret-assignment":
      return [SECRET_ASSIGNMENT_PATTERN];
    case "secret-token":
      return SECRET_TOKEN_PATTERNS;
  }
}

function matchedSnippet(normalized: string, rule: QuarantineRule): string | undefined {
  const scanText = rule === "secret-token" ? maskSafeIdentifiers(normalized) : normalized;
  for (const pattern of patternsForRule(rule)) {
    const match = pattern.exec(scanText);
    if (match === null) continue;
    const snippet = match[0].replace(/\s+/g, " ").trim();
    if (snippet === "") continue;
    return snippet.length > 60 ? `${snippet.slice(0, 57)}...` : snippet;
  }
  return undefined;
}

/** Scan candidate text and produce a redacted preview plus original hash when it matches. */
export function scanTextForQuarantine(text: string): QuarantineFinding | undefined {
  const rule = firstMatchingRule(text);
  if (rule === undefined) return undefined;
  const normalized = normalizeForScan(text);
  const matched = matchedSnippet(normalized, rule);
  const cleaned = neutralizeInjectedText(redactSecrets(text.normalize("NFKC"))).trim();
  const preview =
    cleaned.length > PREVIEW_LIMIT ? `${cleaned.slice(0, PREVIEW_LIMIT - 3)}...` : cleaned;
  return {
    rule,
    preview,
    originalHash: hashText(text),
    ...(matched === undefined ? {} : { matched }),
  };
}

/** File-backed quarantine records under `<dataDir>/quarantine/`; never touches entries. */
export class QuarantineStore {
  private dataDir: string;

  constructor(dataDir: string) {
    this.dataDir = dataDir;
  }

  configure(dataDir: string): void {
    this.dataDir = dataDir;
  }

  get dir(): string {
    return join(this.dataDir, "quarantine");
  }

  async record(input: {
    readonly source: QuarantineSource;
    readonly finding: QuarantineFinding;
  }): Promise<QuarantineWriteResult> {
    const id = `q-${randomUUID()}`;
    const record: QuarantineRecord = {
      id,
      source: input.source,
      rule: input.finding.rule,
      preview: input.finding.preview,
      originalHash: input.finding.originalHash,
      createdAt: new Date().toISOString(),
    };
    const path = join(this.dir, `${id}.json`);
    try {
      await atomicWrite(path, `${JSON.stringify(record, null, 2)}\n`);
      return { ok: true, value: record };
    } catch (error) {
      return {
        ok: false,
        message: `Cannot write quarantine record at ${path}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /**
   * Read-only inspection of the quarantine directory: reports directory read
   * failures and every JSON file whose record is unreadable or misses the
   * minimum id/rule/createdAt shape. Never deletes or rewrites anything.
   */
  async inspect(): Promise<QuarantineInspection> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((name) => name.endsWith(".json")).sort();
    } catch (error) {
      if (isMissingPathError(error)) return { ok: true, dir: this.dir, damaged: [] };
      return {
        ok: false,
        dir: this.dir,
        message: `Cannot read quarantine directory at ${this.dir}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      };
    }
    const damaged: string[] = [];
    for (const name of names) {
      const path = join(this.dir, name);
      let valid = false;
      try {
        const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
        valid =
          typeof parsed === "object" &&
          parsed !== null &&
          !Array.isArray(parsed) &&
          typeof (parsed as Record<string, unknown>).id === "string" &&
          typeof (parsed as Record<string, unknown>).rule === "string" &&
          typeof (parsed as Record<string, unknown>).createdAt === "string";
      } catch {
        valid = false;
      }
      if (!valid) damaged.push(path);
    }
    return { ok: true, dir: this.dir, damaged };
  }

  async list(): Promise<
    | { readonly ok: true; readonly records: QuarantineRecord[] }
    | { readonly ok: false; readonly message: string }
  > {
    let names: string[];
    try {
      const entries = await readdir(this.dir, { withFileTypes: true });
      names = entries
        .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
        .map((entry) => entry.name);
    } catch (error) {
      if (isMissingPathError(error)) return { ok: true, records: [] };
      return {
        ok: false,
        message: `Cannot read quarantine directory at ${this.dir}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const records: QuarantineRecord[] = [];
    for (const name of names) {
      const id = name.slice(0, -".json".length);
      if (!isQuarantineId(id)) continue;
      const path = join(this.dir, name);
      try {
        const parsed = parseQuarantineRecord(JSON.parse(await readFile(path, "utf8")));
        if (parsed !== undefined) records.push(parsed);
      } catch {
        // Ignore corrupt quarantine files so one bad record cannot hide the rest.
      }
    }
    records.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    return { ok: true, records };
  }

  async get(
    id: string,
  ): Promise<
    | { readonly ok: true; readonly record: QuarantineRecord }
    | { readonly ok: false; readonly message: string }
  > {
    if (!isQuarantineId(id)) {
      return { ok: false, message: `Unknown quarantine record: ${id}.` };
    }
    const path = join(this.dir, `${id}.json`);
    try {
      const parsed = parseQuarantineRecord(JSON.parse(await readFile(path, "utf8")));
      if (parsed === undefined || parsed.id !== id) {
        return { ok: false, message: `Corrupt quarantine record: ${id}.` };
      }
      return { ok: true, record: parsed };
    } catch (error) {
      if (isMissingPathError(error)) {
        return { ok: false, message: `Unknown quarantine record: ${id}.` };
      }
      return {
        ok: false,
        message: `Cannot read quarantine record ${id}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  async delete(
    id: string,
  ): Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }> {
    if (!isQuarantineId(id)) {
      return { ok: false, message: `Unknown quarantine record: ${id}.` };
    }
    const path = join(this.dir, `${id}.json`);
    try {
      await rm(path);
      return { ok: true };
    } catch (error) {
      if (isMissingPathError(error)) {
        return { ok: false, message: `Unknown quarantine record: ${id}.` };
      }
      return {
        ok: false,
        message: `Cannot delete quarantine record ${id}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }
}

function isMissingPathError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function isQuarantineId(id: string): boolean {
  return /^q-[A-Za-z0-9-]+$/.test(id) && !id.includes("..");
}

function parseQuarantineRecord(value: unknown): QuarantineRecord | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.source !== "string" ||
    (record.source !== "capture" && record.source !== "model") ||
    typeof record.rule !== "string" ||
    !(QUARANTINE_RULES as readonly string[]).includes(record.rule) ||
    typeof record.preview !== "string" ||
    typeof record.originalHash !== "string" ||
    typeof record.createdAt !== "string"
  ) {
    return undefined;
  }
  return {
    id: record.id,
    source: record.source,
    rule: record.rule as QuarantineRule,
    preview: record.preview,
    originalHash: record.originalHash,
    createdAt: record.createdAt,
  };
}
