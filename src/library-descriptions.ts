/**
 * Shared built-in library descriptions used by both the host system prompt
 * and the dream agent instructions, so the two prompts never drift apart.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { PROFILE_DOCUMENT_CHAR_LIMIT } from "./entry-file.js";

/** What the profile library holds; reads correctly after "holds" and after "propose profile for". */
export const PROFILE_LIBRARY_DESCRIPTION =
  "who the user is and how the user wants things done (preferences, habits, working style, likes and dislikes, instructions about how work should be done, language and reading constraints, how the user wants to be talked to)";

/** Profile admission rule (ADR-0068); both prompts carry it verbatim. */
export const PROFILE_ADMISSION_RULE =
  'Profile admission is eager: a user statement that reveals a preference, a habit, a working style, a like or dislike, an instruction about how work should be done, a language or reading constraint, or how the user wants to be talked to is a profile candidate the first time it appears, however small or casual it looks. Do not wait for it to repeat: a fresh session that reads the preference already acts on it, so it passes the new-session test at first sight, and a later repetition only sharpens the existing entry by name. What never enters profile is what happened in a session (a bug fixed, a commit, a measurement, a task status); a preference stated once is a fact about the person, not a single event to wait out. State the rule about the person ("prefers short answers"), never a narration of what the user said. Write profile entries in the language the user reads (Chinese for this user).';

/** Fixed entry name of the single profile persona document (ADR-0070). */
export const PROFILE_DOCUMENT_NAME = "user-persona";

/**
 * The five sections every profile persona document carries, in order (ADR-0070).
 * The document renders these headings in the language the user reads.
 */
export const PROFILE_DOCUMENT_SECTIONS = [
  "Core positioning and focus areas",
  "Thinking and working style",
  "Communication and expression style",
  "Strengths, blind spots and potential friction points",
  "Collaboration guide for agents",
] as const;

/** Max characters of one `summary:` line inside the persona document. */
export const PROFILE_SUMMARY_LINE_LIMIT = 120;

/** Writing-style rule for the persona document (ADR-0070, ADR-0071): plain words, short summaries. */
export const PROFILE_DOCUMENT_STYLE_RULE = `Write the document in plain everyday words in the language the user reads, the way a coworker would describe the person: short sentences, blunt or snarky wording welcome, no formal or pretty prose. Keep each heading to a few words and each \`summary:\` line about 20 characters (at most ${PROFILE_SUMMARY_LINE_LIMIT} characters): the full document is injected into the system prompt every turn, so every line spends tokens; keep it tight within the ${PROFILE_DOCUMENT_CHAR_LIMIT.toLocaleString("en-US")}-character budget.`;
