/**
 * The memory entry format: one Markdown list line per entry,
 * `- [category] content`. Parsing never throws on a bad line; the caller decides
 * whether an invalid line is ignored (injection) or reported (status).
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export const MEMORY_CATEGORIES = [
  "preference",
  "architecture",
  "decision",
  "convention",
  "gotcha",
  "workflow",
  "user-profile",
] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

/** Change-log scope: "domain" marks a v3 domain write ("project" is legacy). */
export type MemoryScope = "global" | "domain" | "project";

export interface MemoryEntry {
  readonly category: MemoryCategory;
  readonly content: string;
  /** 1-based line number in the stored file, for status and candidate lists. */
  readonly line: number;
  /** Sidecar timestamps; absent for entries written before v1.1. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
}
export interface InvalidMemoryLine {
  readonly line: number;
  readonly text: string;
  readonly reason: string;
}

export interface ParsedMemory {
  /** The normalized text the entries were parsed from (BOM removed, CRLF/CR to LF). */
  readonly text: string;
  readonly entries: MemoryEntry[];
  readonly invalid: InvalidMemoryLine[];
}

const ENTRY_PATTERN = /^- \[([^\]]+)\] (.*)$/;

export function isMemoryCategory(value: string): value is MemoryCategory {
  return (MEMORY_CATEGORIES as readonly string[]).includes(value);
}

/** Parse a memory file. Blank lines are ignored; other non-conforming lines become `invalid`. */
export function parseMemory(raw: string): ParsedMemory {
  const text = normalizeLineEndings(stripBom(raw));
  const lines = text.split("\n");
  const entries: MemoryEntry[] = [];
  const invalid: InvalidMemoryLine[] = [];

  lines.forEach((line, index) => {
    if (line.trim() === "") return;
    const match = ENTRY_PATTERN.exec(line);
    if (!match) {
      invalid.push({ line: index + 1, text: line, reason: 'expected "- [category] content"' });
      return;
    }
    const category = match[1] ?? "";
    const content = match[2] ?? "";
    if (!isMemoryCategory(category)) {
      invalid.push({
        line: index + 1,
        text: line,
        reason: `unknown category "${category}" (expected one of ${MEMORY_CATEGORIES.join(", ")})`,
      });
      return;
    }
    if (content.trim() === "") {
      invalid.push({ line: index + 1, text: line, reason: "entry content is empty" });
      return;
    }
    entries.push({ category, content, line: index + 1 });
  });

  return { text, entries, invalid };
}

/** Fold any newline inside one entry into a single space; entries are single-line facts. */
export function foldToSingleLine(content: string): string {
  return content.replace(/\r\n/g, "\n").replace(/\r/g, "\n").replace(/\n/g, " ");
}

export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
