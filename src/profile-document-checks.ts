/**
 * Deterministic style checks for the single profile persona document: line
 * length, one-fact-once duplication inside the document and rule-file copying.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import { PROFILE_SUMMARY_LINE_LIMIT } from "./library-descriptions.js";
import { searchTerms } from "./search.js";

export type ProfileDocumentIssueCode =
  | "summary-too-long"
  | "summary-repeats-body"
  | "duplicate-fact"
  | "repeated-concept"
  | "rule-file-reference";

export interface ProfileDocumentIssue {
  readonly code: ProfileDocumentIssueCode;
  readonly line: number;
  readonly otherLine?: number;
  readonly message: string;
}

export interface ProfileDocumentCheckInput {
  readonly body: string;
  readonly description?: string;
}

interface ParsedLine {
  readonly line: number;
  readonly kind: "summary" | "content";
  readonly section: string;
  readonly text: string;
  readonly normalized: string;
  readonly tokens: ReadonlySet<string>;
}

interface ConceptGroup {
  readonly concept: string;
  readonly terms: readonly string[];
}

const SUMMARY_LINE = /^\s*summary\s*:\s*(.*)$/i;
const HEADING_LINE = /^\s{0,3}#{1,6}\s+(.*)$/;
const BULLET_PREFIX = /^\s*(?:[-*+]|\d+[.)])\s+/;
const BOLD_LABEL = /^\s*\*\*[^*]+\*\*\s*$/;
const FENCE_LINE = /^\s*(?:```|~~~)/;
const RULE_LINE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const RULE_FILE_REFERENCE = /\b(?:behavior|agents|claude|skill|system|append_system)\.md\b/i;
const ASCII_TERM = /^[a-z0-9 ]+$/;

/**
 * Synonym groups for facts that a duplicate document tends to restate in
 * different words. Written as escapes because `src` is gated to ASCII.
 */
const CONCEPT_GROUPS: readonly ConceptGroup[] = [
  {
    concept: "evidence and verification",
    terms: [
      "\u5b9e\u6d4b",
      "\u8bc1\u636e",
      "\u5192\u70df",
      "\u63a8\u6f14",
      "\u9a8c\u8bc1",
      "evidence",
      "verified",
      "smoke test",
    ],
  },
  { concept: "plain-language wording", terms: ["\u672f\u8bed", "jargon"] },
  {
    concept: "keeping code just in case",
    terms: ["\u4ee5\u9632\u4e07\u4e00", "\u4e07\u4e00\u8981\u7528", "\u4e07\u4e00", "just in case"],
  },
  { concept: "quota sensitivity", terms: ["\u989d\u5ea6", "token", "tokens", "quota"] },
  {
    concept: "unattended runs",
    terms: [
      "\u65e0\u4eba\u503c\u5b88",
      "\u6302\u4efb\u52a1",
      "\u7761\u524d",
      "\u665a\u4e0a\u6302",
      "unattended",
      "overnight",
    ],
  },
  {
    concept: "roast tone",
    terms: [
      "\u9a82",
      "\u810f\u8bdd",
      "\u73bb\u7483\u5fc3",
      "\u8fdb\u653b\u6027",
      "roast",
      "profanity",
    ],
  },
];

function tokenSet(text: string): ReadonlySet<string> {
  return new Set(searchTerms(text));
}

function parseBody(body: string): ParsedLine[] {
  const lines: ParsedLine[] = [];
  const rawLines = body.split(/\r?\n/);
  let section = "";
  let inFence = false;
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index] ?? "";
    if (FENCE_LINE.test(raw)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const heading = HEADING_LINE.exec(raw);
    if (heading !== null) {
      section = (heading[1] ?? "").trim();
      continue;
    }
    if (raw.trim() === "" || BOLD_LABEL.test(raw) || RULE_LINE.test(raw)) continue;
    const summary = SUMMARY_LINE.exec(raw);
    if (summary !== null) {
      const text = (summary[1] ?? "").trim();
      lines.push({
        line: index + 1,
        kind: "summary",
        section,
        text,
        normalized: text.toLowerCase(),
        tokens: tokenSet(text),
      });
      continue;
    }
    const text = raw.replace(BULLET_PREFIX, "").trim();
    if (text === "") continue;
    lines.push({
      line: index + 1,
      kind: "content",
      section,
      text,
      normalized: text.toLowerCase(),
      tokens: tokenSet(text),
    });
  }
  return lines;
}

function sharedTokens(left: ReadonlySet<string>, right: ReadonlySet<string>): string[] {
  const shared: string[] = [];
  for (const token of left) {
    if (right.has(token)) shared.push(token);
  }
  return shared.sort((a, b) => a.localeCompare(b));
}

function containment(
  shared: readonly string[],
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): number {
  const smaller = Math.min(left.size, right.size);
  return smaller === 0 ? 0 : shared.length / smaller;
}

function isDuplicatePair(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
  shared: readonly string[],
): boolean {
  if (shared.length >= 3 && containment(shared, left, right) >= 0.25) return true;
  return shared.length >= 2 && containment(shared, left, right) >= 0.5;
}

function containsTerm(text: string, term: string): boolean {
  if (!ASCII_TERM.test(term)) return text.includes(term);
  let from = 0;
  while (true) {
    const at = text.indexOf(term, from);
    if (at === -1) return false;
    const before = at === 0 ? "" : (text[at - 1] ?? "");
    const after = text[at + term.length] ?? "";
    if (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after)) return true;
    from = at + 1;
  }
}

/** Return every deterministic style issue in one profile persona document. */
export function findProfileDocumentIssues(
  input: ProfileDocumentCheckInput,
): ProfileDocumentIssue[] {
  const issues: ProfileDocumentIssue[] = [];
  const lines = parseBody(input.body);
  const description = input.description?.trim() ?? "";
  const descriptionLine =
    description === ""
      ? undefined
      : {
          line: 0,
          kind: "description" as const,
          section: "description",
          text: description,
          normalized: description.toLowerCase(),
          tokens: tokenSet(description),
        };
  const allLines = descriptionLine === undefined ? lines : [descriptionLine, ...lines];

  for (const line of allLines) {
    if (line.line === 0) continue;
    if (line.kind === "summary" && line.text.length > PROFILE_SUMMARY_LINE_LIMIT) {
      issues.push({
        code: "summary-too-long",
        line: line.line,
        message: `line ${line.line}: summary is ${line.text.length} characters, over the ${PROFILE_SUMMARY_LINE_LIMIT}-character limit`,
      });
    }
    const ruleMatch = RULE_FILE_REFERENCE.exec(line.text);
    if (ruleMatch !== null) {
      issues.push({
        code: "rule-file-reference",
        line: line.line,
        message: `line ${line.line}: references rule file ${ruleMatch[0]}; state the user's behaviour instead of copying another rule file`,
      });
    }
  }

  const reportedPairs = new Set<string>();
  const pairKey = (left: number, right: number): string =>
    left < right ? `${left}:${right}` : `${right}:${left}`;

  for (const summaryLine of lines) {
    if (summaryLine.kind !== "summary") continue;
    for (const contentLine of lines) {
      if (contentLine.kind !== "content") continue;
      const shared = sharedTokens(summaryLine.tokens, contentLine.tokens);
      if (shared.length < 2) continue;
      reportedPairs.add(pairKey(summaryLine.line, contentLine.line));
      issues.push({
        code: "summary-repeats-body",
        line: summaryLine.line,
        otherLine: contentLine.line,
        message: `line ${summaryLine.line}: summary restates line ${contentLine.line} (${shared.join(", ")})`,
      });
    }
  }

  if (descriptionLine !== undefined) {
    for (const line of lines) {
      const shared = sharedTokens(descriptionLine.tokens, line.tokens);
      if (shared.length < 2) continue;
      reportedPairs.add(pairKey(descriptionLine.line, line.line));
      issues.push({
        code: "duplicate-fact",
        line: line.line,
        otherLine: 0,
        message: `line ${line.line}: repeats the entry description (${shared.join(", ")})`,
      });
    }
  }

  for (let leftIndex = 0; leftIndex < lines.length; leftIndex += 1) {
    const left = lines[leftIndex];
    if (left === undefined) continue;
    for (let rightIndex = leftIndex + 1; rightIndex < lines.length; rightIndex += 1) {
      const right = lines[rightIndex];
      if (right === undefined) continue;
      if (left.kind === "summary" && right.kind === "content") continue;
      if (left.kind === "content" && right.kind === "summary") continue;
      const key = pairKey(left.line, right.line);
      if (reportedPairs.has(key)) continue;
      const shared = sharedTokens(left.tokens, right.tokens);
      if (!isDuplicatePair(left.tokens, right.tokens, shared)) continue;
      reportedPairs.add(key);
      issues.push({
        code: "duplicate-fact",
        line: right.line,
        otherLine: left.line,
        message: `line ${right.line}: repeats line ${left.line} (${shared.join(", ")})`,
      });
    }
  }

  for (const group of CONCEPT_GROUPS) {
    const hitLines = allLines.filter((line) =>
      group.terms.some((term) => containsTerm(line.normalized, term)),
    );
    if (hitLines.length < 2) continue;
    const labels = hitLines.map((line) => (line.line === 0 ? "description" : `line ${line.line}`));
    issues.push({
      code: "repeated-concept",
      line: hitLines[1]?.line ?? 0,
      otherLine: hitLines[0]?.line ?? 0,
      message: `concept "${group.concept}" repeats across ${labels.join(", ")}`,
    });
  }

  issues.sort(
    (left, right) =>
      left.line - right.line ||
      left.code.localeCompare(right.code) ||
      (left.otherLine ?? -1) - (right.otherLine ?? -1),
  );
  return issues;
}

/** Short single-line rendering of issues for refusal errors. */
export function formatProfileDocumentIssues(
  issues: readonly ProfileDocumentIssue[],
  limit = 4,
): string {
  const shown = issues.slice(0, limit).map((issue) => issue.message);
  const omitted = issues.length - shown.length;
  return omitted > 0 ? `${shown.join("; ")}; and ${omitted} more` : shown.join("; ");
}
