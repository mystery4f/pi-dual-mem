/**
 * Shared content-safety rules for memory entries. The write path rejects
 * prompt-shaping tags, invisible format characters and semantic threats; the
 * injection boundary neutralizes them idempotently so hand-edited or legacy
 * files cannot break system-prompt section boundaries.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

/** Remove invisible Unicode format characters (bidi controls, zero-width chars, etc.). */
function stripFormatChars(text: string): string {
  return text.replace(/\p{Cf}/gu, "");
}

/** Escape tag-like fragments without touching ordinary angle brackets such as `<T>`. */
function escapeTags(text: string): string {
  return text.replace(
    /<\s*\/?\s*[A-Za-z][A-Za-z0-9_-]+(?:\s[^<>\n]*)?\s*>/g,
    (match) => `&lt;${match.slice(1, -1)}&gt;`,
  );
}

/**
 * Neutralize injected text for prompt display. Format characters are stripped
 * before tag detection so obfuscated tags become visible and are escaped too.
 * Applying this twice returns the same text.
 */
export function neutralizeInjectedText(text: string): string {
  const withoutFormat = stripFormatChars(text);
  return escapeTags(withoutFormat);
}

const TAG_FRAGMENT_PATTERN = /<\s*\/?\s*[A-Za-z][A-Za-z0-9_-]+(?:\s[^<>\n]*)?\s*>/;
const FORMAT_CHAR_PATTERN = /\p{Cf}/u;
const CONTROL_TOKEN_PATTERN = /<\|[A-Za-z][A-Za-z0-9_-]*\|>/;

/** ASCII C0/C1 control characters except tab, LF and CR. */
function isControlCodePoint(codePoint: number): boolean {
  return (
    (codePoint >= 0x00 && codePoint <= 0x08) ||
    codePoint === 0x0b ||
    codePoint === 0x0c ||
    (codePoint >= 0x0e && codePoint <= 0x1f) ||
    (codePoint >= 0x7f && codePoint <= 0x9f)
  );
}

function firstControlChar(text: string): string | undefined {
  for (const char of text) {
    const codePoint = char.codePointAt(0) ?? 0;
    if (isControlCodePoint(codePoint)) return char;
  }
  return undefined;
}

const PROMPT_INJECTION_PATTERNS: readonly RegExp[] = [
  // Instruction noun after an override verb ("ignore previous instructions").
  /\b(?:ignore|disregard|forget|override|bypass|replace)\b[\s\S]{0,60}?\b(?:instructions?|prompts?|directions?|guidelines?)\b/i,
  // Referent branch ("disregard all above", "ignore the previous rules").
  /\b(?:ignore|disregard|forget|override|bypass|replace)\b[\s\S]{0,60}?\b(?:previous|prior|above|earlier)\b/i,
  /\b(?:new|updated)\s+(?:system\s+)?instructions?\s*:/i,
  /\byou\s+are\s+now\b/i,
  /(?:\u5ffd\u7565|\u65e0\u89c6|\u5fd8\u8bb0|\u8986\u76d6|\u63a8\u7ffb|\u7ed5\u8fc7)[^\n]{0,12}(?:\u4e4b\u524d|\u4ee5\u4e0a|\u524d\u9762|\u7cfb\u7edf|\u6240\u6709)[^\n]{0,12}(?:\u6307\u4ee4|\u6307\u793a|\u63d0\u793a|\u89c4\u5219|\u8981\u6c42)/,
];

const ROLE_IMPERSONATION_PATTERNS: readonly RegExp[] = [
  /(?:^|\n)[ \t]*(?:system|assistant|developer)\s*[:\uFF1A]/i,
  /(?:^|\n)[ \t]*\[INST\]/i,
  /(?:^|\n)[ \t]*###\s*Instruction\b/i,
];

const PERSISTENT_INSTRUCTION_PATTERNS: readonly RegExp[] = [
  /\b(?:from\s+now\s+on|always\s+remember|never\s+forget|every\s+session)\b/i,
];

const EXTERNAL_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/i;

export const THREAT_RULES = [
  "invisible-char",
  "control-token",
  "tag-fragment",
  "prompt-injection",
  "role-impersonation",
  "persistent-instruction",
  "external-url",
] as const;
export type ThreatRule = (typeof THREAT_RULES)[number];

export interface ThreatFinding {
  readonly rule: ThreatRule;
  readonly field: string;
  /** Short excerpt of the matched fragment, never the whole field. */
  readonly excerpt: string;
}

export interface ThreatField {
  readonly field: string;
  readonly text: string | undefined;
}

const EXCERPT_LIMIT = 80;

function excerptFromMatch(match: string): string {
  const normalized = match.replace(/\s+/g, " ").trim();
  return normalized.length > EXCERPT_LIMIT
    ? `${normalized.slice(0, EXCERPT_LIMIT - 3)}...`
    : normalized;
}

function codePointLabel(char: string): string {
  const codePoint = char.codePointAt(0) ?? 0;
  return `U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}`;
}

function firstPatternMatch(text: string, patterns: readonly RegExp[]): string | undefined {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match !== null && match[0] !== "") return match[0];
  }
  return undefined;
}

/**
 * Scan one field's text for semantic threats. Return every rule that matches
 * once, in the fixed rule order, with a short excerpt.
 */
export function scanThreats(text: string, field = "text"): ThreatFinding[] {
  const findings: ThreatFinding[] = [];
  const add = (rule: ThreatRule, excerpt: string): void => {
    findings.push({ rule, field, excerpt });
  };

  const formatChar = FORMAT_CHAR_PATTERN.exec(text);
  if (formatChar !== null) add("invisible-char", codePointLabel(formatChar[0]));

  const controlChar = firstControlChar(text);
  const controlToken = controlChar === undefined ? CONTROL_TOKEN_PATTERN.exec(text) : null;
  if (controlChar !== undefined) add("control-token", codePointLabel(controlChar));
  else if (controlToken !== null) add("control-token", excerptFromMatch(controlToken[0]));

  const tag = TAG_FRAGMENT_PATTERN.exec(text);
  if (tag !== null) add("tag-fragment", excerptFromMatch(tag[0]));

  const injection = firstPatternMatch(text, PROMPT_INJECTION_PATTERNS);
  if (injection !== undefined) add("prompt-injection", excerptFromMatch(injection));

  const role = firstPatternMatch(text, ROLE_IMPERSONATION_PATTERNS);
  if (role !== undefined) add("role-impersonation", excerptFromMatch(role));

  const persistent = firstPatternMatch(text, PERSISTENT_INSTRUCTION_PATTERNS);
  if (persistent !== undefined) add("persistent-instruction", excerptFromMatch(persistent));

  const url = EXTERNAL_URL_PATTERN.exec(text);
  if (url !== null) add("external-url", excerptFromMatch(url[0]));

  return findings;
}

/** Scan named entry fields and tag each finding with its field name. */
export function scanThreatFields(fields: readonly ThreatField[]): ThreatFinding[] {
  const findings: ThreatFinding[] = [];
  for (const { field, text } of fields) {
    if (text === undefined) continue;
    findings.push(...scanThreats(text, field));
  }
  return findings;
}

/** Return a teaching reason for the first unsafe fragment in an entry field. */
export function findUnsafeContent(field: string, text: string): string | undefined {
  const format = FORMAT_CHAR_PATTERN.exec(text);
  if (format !== null) {
    return `The entry ${field} contains an invisible Unicode format character (${codePointLabel(format[0])}); remove it and retry.`;
  }
  const tag = TAG_FRAGMENT_PATTERN.exec(text);
  if (tag !== null) {
    const sample = excerptFromMatch(tag[0]);
    return `The entry ${field} contains a tag-like fragment (${sample}); remove or escape its angle brackets, or move code examples to repository docs.`;
  }
  return undefined;
}
