/**
 * The v3 entry format: one Markdown file per memory entry under
 * `entries/<slug>.md`. Frontmatter carries the locating key (`name`), the
 * optional routing text (`description`) and metadata (`type`, `created`,
 * `modified`); the body carries the fact itself (ADR-0016). Injection never
 * sends the body — the index line is derived on load.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { createHash } from "node:crypto";
import {
  foldToSingleLine,
  isMemoryCategory,
  MEMORY_CATEGORIES,
  type MemoryCategory,
  normalizeLineEndings,
  stripBom,
} from "./memory.js";

export const ENTRY_NAME_LIMIT = 120;
export const DEFAULT_ENTRY_BODY_LIMIT = 4_000;
export const PROFILE_DOCUMENT_CHAR_LIMIT = 2_000;
export const DEFAULT_DESCRIPTION_LIMIT = 200;
/** Entry file names are cut to this many UTF-8 bytes; truncation adds a hash. */
export const SLUG_BYTE_LIMIT = 80;

export interface EntryFrontmatter {
  readonly name: string;
  readonly description?: string;
  /** Name of the same-library entry this entry replaces. */
  readonly supersedes?: string;
  /** UTC date (`YYYY-MM-DD`) after which this entry retires from injection. */
  readonly validUntil?: string;
  readonly type: MemoryCategory;
  readonly createdAt?: string;
  readonly modifiedAt?: string;
}

export interface EntryRecord extends EntryFrontmatter {
  /** The fact itself; may span lines. */
  readonly body: string;
}

export interface InvalidEntryFile {
  readonly file: string;
  readonly reason: string;
}

const KNOWN_KEYS = [
  "name",
  "description",
  "supersedes",
  "validUntil",
  "type",
  "created",
  "modified",
] as const;

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True only for a real calendar date in strict `YYYY-MM-DD` form. */
function isValidUtcDate(value: string): boolean {
  const match = ISO_DATE.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/**
 * Parse one entry file's text. Never throws: a hand-edited file that does not
 * conform is reported through `InvalidEntryFile` by the caller. Body content
 * is kept as-is (line endings normalized, BOM removed).
 */
export function parseEntryFile(
  raw: string,
  file: string,
): { entry: EntryRecord } | { invalid: InvalidEntryFile } {
  const text = normalizeLineEndings(stripBom(raw));
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") {
    return { invalid: { file, reason: 'entry files must start with a "---" frontmatter block' } };
  }
  const close = lines.findIndex((line, index) => index > 0 && line.trim() === "---");
  if (close === -1) {
    return { invalid: { file, reason: "frontmatter block is not closed" } };
  }

  const fields = new Map<string, string>();
  for (const line of lines.slice(1, close)) {
    if (line.trim() === "") continue;
    const separator = line.indexOf(":");
    if (separator === -1) {
      return { invalid: { file, reason: `frontmatter line is not "key: value": ${line.trim()}` } };
    }
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1).trim();
    if (!(KNOWN_KEYS as readonly string[]).includes(key)) {
      return { invalid: { file, reason: `unknown frontmatter key "${key}"` } };
    }
    fields.set(key, value);
  }

  const name = fields.get("name") ?? "";
  const type = fields.get("type") ?? "";
  if (name === "")
    return { invalid: { file, reason: 'frontmatter key "name" is missing or empty' } };
  if (!isMemoryCategory(type)) {
    return {
      invalid: {
        file,
        reason: `unknown type "${type}" (expected one of ${MEMORY_CATEGORIES.join(", ")})`,
      },
    };
  }

  const validUntil = fields.get("validUntil");
  if (validUntil !== undefined && !isValidUtcDate(validUntil)) {
    return {
      invalid: {
        file,
        reason: `invalid validUntil "${validUntil}" (expected a YYYY-MM-DD UTC date)`,
      },
    };
  }

  const body = lines
    .slice(close + 1)
    .join("\n")
    .replace(/^\n+/, "")
    .replace(/\n+$/, "");
  const createdAt = fields.get("created") || undefined;
  const modifiedAt = fields.get("modified") || undefined;
  const supersedes = fields.get("supersedes") || undefined;
  return {
    entry: {
      name,
      description: fields.get("description") || undefined,
      ...(supersedes === undefined ? {} : { supersedes }),
      ...(validUntil === undefined ? {} : { validUntil }),
      type,
      createdAt,
      modifiedAt,
      body,
    },
  };
}

/** Serialize one entry to its file text; always ends with exactly one newline. */
export function serializeEntryFile(entry: EntryRecord): string {
  const lines = ["---", `name: ${foldToSingleLine(entry.name)}`];
  if (entry.description !== undefined)
    lines.push(`description: ${foldToSingleLine(entry.description)}`);
  if (entry.supersedes !== undefined)
    lines.push(`supersedes: ${foldToSingleLine(entry.supersedes)}`);
  if (entry.validUntil !== undefined)
    lines.push(`validUntil: ${foldToSingleLine(entry.validUntil)}`);
  lines.push(`type: ${entry.type}`);
  lines.push(`created: ${entry.createdAt ?? new Date().toISOString()}`);
  lines.push(`modified: ${entry.modifiedAt ?? new Date().toISOString()}`);
  lines.push("---");
  const body = entry.body.replace(/\n+$/, "");
  return `${lines.join("\n")}\n\n${body}\n`;
}

/**
 * The index line injection sends for one entry: `- [type] name — description`.
 * A missing description falls back to the body: the text after the first
 * sentence break when the body continues past it, else the body itself.
 */
/** `name — description`, the part every index line shares. */
export function indexDetail(
  entry: Pick<EntryRecord, "name" | "description" | "body">,
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): string {
  const derived = entry.description ?? defaultDescription(entry.body, descriptionLimit);
  const description =
    derived.length > descriptionLimit ? derived.slice(0, descriptionLimit) : derived;
  return `${entry.name} — ${description}`;
}

/**
 * The index line injection sends for one entry: `- [type] name — description`.
 * A missing description falls back to the body: the text after the first
 * sentence break when the body continues past it, else the body itself.
 */
export function indexLine(
  entry: Pick<EntryRecord, "type" | "name" | "description" | "body">,
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): string {
  return `- [${entry.type}] ${indexDetail(entry, descriptionLimit)}`;
}

/**
/**
 * Sentence-break characters that split a fact into `name — description`:
 * CJK full stops, exclamation, question, semicolon and colon, the em dash
 * used by this repo's memory style, and the ASCII equivalents. Written as
 * escapes because `src` is gated to ASCII (check:english).
 */
const SENTENCE_BREAKS = "\u3002\uff01\uff1f\uff1b\uff1a\u2014!?;";

function firstBreak(text: string): number {
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char !== undefined && SENTENCE_BREAKS.includes(char)) return index;
  }
  return -1;
}

/**
 * Derive the description from the body: text after the first sentence break
 * when such a break splits the body into two parts, else the whole body
 * folded to one line.
 */
export function defaultDescription(
  body: string,
  descriptionLimit = DEFAULT_DESCRIPTION_LIMIT,
): string {
  const single = foldToSingleLine(body).trim();
  const breakAt = firstBreak(single);
  const rest = breakAt === -1 ? "" : single.slice(breakAt + 1).trim();
  const description = rest === "" ? single : rest;
  return description.length > descriptionLimit
    ? description.slice(0, descriptionLimit)
    : description;
}

/**
 * The first sentence of a text, used to name converted legacy lines. Cut at
 * the first sentence break, folded to one line, the break and any trailing
 * whitespace dropped (a name is a label, not a sentence) and the result cut to
 * `ENTRY_NAME_LIMIT` characters.
 */
export function firstSentence(text: string): string {
  const single = foldToSingleLine(text).trim();
  const breakAt = firstBreak(single);
  const cut = breakAt === -1 ? single : single.slice(0, breakAt);
  const sentence = trimTrailingBreaks(cut);
  return sentence.length > ENTRY_NAME_LIMIT ? sentence.slice(0, ENTRY_NAME_LIMIT) : sentence;
}

/** Drop sentence breaks and whitespace from the end of a name. */
export function trimTrailingBreaks(text: string): string {
  let end = text.length;
  while (end > 0) {
    const char = text[end - 1];
    if (char === undefined || (!SENTENCE_BREAKS.includes(char) && !/\s/.test(char))) break;
    end -= 1;
  }
  return text.slice(0, end);
}

// Built from string escapes so the control-character range survives linting
// rules that reject control characters inside regex literals.
const UNSAFE_SLUG_CHARS = new RegExp(`[/\\\\:*?"<>|${"\\u0000"}-${"\\u001f"}]`, "g");
/**
 * Encode an entry name into one file-system-safe slug: forbidden characters
 * become `_`; trailing dots and spaces are removed. A name over
 * `SLUG_BYTE_LIMIT` UTF-8 bytes is cut to a whole character under the limit
 * and suffixed with `-<sha256[0..8]>` of the cleaned name.
 */
export function slugForName(name: string): string {
  const cleaned = name
    .replace(UNSAFE_SLUG_CHARS, "_")
    .replace(/[. ]+$/g, "")
    .replace(/^[._ ]+/g, "")
    .replace(/[._ ]+$/g, "")
    .trim();
  const base = cleaned === "" ? "entry" : cleaned;
  // Room for the `-<hash8>` suffix the over-limit branch appends.
  const cut = cutToByteLimit(base, SLUG_BYTE_LIMIT - 9);
  if (cut === base) return base;
  const hash = createHash("sha256").update(base, "utf8").digest("hex").slice(0, 8);
  return `${cut}-${hash}`;
}

/** Cut a string to at most `limit` UTF-8 bytes without splitting a character. */
function cutToByteLimit(text: string, limit: number): string {
  if (Buffer.byteLength(text, "utf8") <= limit) return text;
  let cut = text;
  while (Buffer.byteLength(cut, "utf8") > limit) cut = cut.slice(0, -1);
  return cut;
}
