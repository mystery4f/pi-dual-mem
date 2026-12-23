/**
 * Deterministic admission checks for memory writes: reject session
 * logs, notes and dated narratives that fail the new-session usefulness test.
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

export type MemoryAdmissionField = "name" | "description" | "content";

export type MemoryAdmissionRule = "log-name" | "calendar-date" | "session-narrative";

export interface MemoryAdmissionViolation {
  readonly field: MemoryAdmissionField;
  readonly rule: MemoryAdmissionRule;
  readonly match: string;
}

export interface MemoryAdmissionInput {
  readonly name: string;
  readonly description?: string;
  readonly content: string;
}

export interface MemoryAdmissionOptions {
  /**
   * True when the upsert targets a location that already holds an entry with
   * this name: legacy names keep their name, while description and content
   * still pass every admission rule.
   */
  readonly existingName?: boolean;
}

const CALENDAR_DATE =
  /(?<!\d)(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])[-/.](?:0?[1-9]|[12]\d|3[01])(?!\d)|\d{4}\s*\u5e74\s*\d{1,2}\s*\u6708\s*\d{1,2}\s*\u65e5/u;

const LOG_NAME =
  /^(?:(?:record|note|log)\s*[:\uFF1A]|add\s+(?:note|entry|memory)(?:\s*[:\uFF1A]|\b)|recorded\b|logged\b|\u8bb0\u5f55|\u65b0\u589e\u6761\u76ee)/iu;

// Session-log phrasing: an evidence heading only at the start of a line,
// "user confirmed"/"this session"/"this round"/"in the conversation"/"today"/
// "yesterday", and their English counterparts. All CJK characters stay escaped
// so the English source gate passes.
const SESSION_NARRATIVE = new RegExp(
  [
    "^[ \\t]*(?:(?:#{1,6}|[-*+>]|\\d+[.)])[ \\t]*)*(?:\\*\\*|__)?(?:\\u8bc1\\u636e|evidence)[ \\t]*[:\\uFF1A]",
    "\\u7528\\u6237\\u9010\\u8f6e\\u786e\\u8ba4",
    "\\u672c\\u6b21\\u4f1a\\u8bdd",
    "\\u672c\\u8f6e",
    "\\u4f1a\\u8bdd\\u4e2d",
    "\\u4eca\\u5929",
    "\\u6628\\u5929",
    "\\buser confirmed\\b",
    "\\bin this session\\b",
    "\\bthis session\\b",
    "\\bthis round\\b",
    "\\btoday\\b",
    "\\byesterday\\b",
    "\\bjust now\\b",
  ].join("|"),
  "imu",
);

/** Remediation guidance for dream proposal refusals that accept a reason argument. */
export const MEMORY_ADMISSION_PROPOSAL_GUIDANCE =
  'Entry fields must pass the new-session test: state a timeless rule or fact a fresh session can use, not a session log, note or dated narrative. Remove dates, "Evidence:" sections and session narration; keep provenance and capture evidence only in the reason argument, or skip the write and leave session logs to llm-wiki. A fact already documented in repository docs, user instruction files (the agent AGENTS.md, its parent AGENTS.md and the extra context directory) or the LLM wiki must not be proposed as memory; memory is justified only when those docs do not contain it.';

/** Remediation guidance for direct write refusals without a reason argument. */
export const MEMORY_ADMISSION_DIRECT_GUIDANCE =
  'Entry fields must pass the new-session test: state a timeless rule or fact a fresh session can use, not a session log, note or dated narrative. Remove dates, "Evidence:" sections and session narration; skip the write and leave session logs and notes to llm-wiki. A fact already documented in repository docs, user instruction files (the agent AGENTS.md, its parent AGENTS.md and the extra context directory) or the LLM wiki must not be saved as memory; memory is justified only when those docs do not contain it.';
/**
 * Return the first admission violation in an upsert's stored fields, or
 * undefined when the fields look like timeless memory. The reason argument is
 * intentionally not inspected: it is where provenance belongs.
 */
export function findMemoryAdmissionViolation(
  input: MemoryAdmissionInput,
  options: MemoryAdmissionOptions = {},
): MemoryAdmissionViolation | undefined {
  const name = input.name.trim();
  const skipName = options.existingName === true;
  if (!skipName) {
    const logName = LOG_NAME.exec(name);
    if (logName !== null) return { field: "name", rule: "log-name", match: logName[0] };
  }
  const fields: [MemoryAdmissionField, string][] = [];
  if (!skipName) fields.push(["name", name]);
  fields.push(["description", input.description ?? ""], ["content", input.content]);
  for (const [field, text] of fields) {
    const date = CALENDAR_DATE.exec(text);
    if (date !== null) return { field, rule: "calendar-date", match: date[0] };
  }
  for (const [field, text] of fields) {
    const narrative = SESSION_NARRATIVE.exec(text);
    if (narrative !== null) return { field, rule: "session-narrative", match: narrative[0] };
  }
  return undefined;
}

/** Human-readable, teachable description of one admission violation. */
export function describeMemoryAdmissionViolation(violation: MemoryAdmissionViolation): string {
  const subject = violation.field;
  switch (violation.rule) {
    case "log-name":
      return `${subject} starts with a note-taking label (${JSON.stringify(violation.match)})`;
    case "calendar-date":
      return `${subject} contains the calendar date ${JSON.stringify(violation.match)}`;
    case "session-narrative":
      return `${subject} contains session-log phrasing (${JSON.stringify(violation.match)})`;
  }
}
