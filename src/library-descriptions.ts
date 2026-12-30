/**
 * Shared built-in library descriptions used by both the host system prompt
 * and the dream agent instructions, so the two prompts never drift apart.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import { PROFILE_DOCUMENT_CHAR_LIMIT } from "./entry-file.js";
import { normalizeEntryName } from "./entry-store.js";

/** What the profile library holds; reads correctly after "holds" and after "propose profile for". */
export const PROFILE_LIBRARY_DESCRIPTION =
  "who the user is and how the user wants to be talked to and worked with (identity and background, language and reading constraints, personality, thinking style, communication style, strengths and weak spots, general collaboration preferences)";

/** Profile admission rule (ADR-0068, ADR-0074); the always-on dream instructions and the profile guide carry it verbatim. */
export const PROFILE_ADMISSION_RULE =
  'Profile admission is eager for person facts: a user statement that reveals identity or background, a language or reading constraint, personality, thinking style, communication style, a strength or weak spot, a like or dislike, or a general collaboration preference is a profile candidate the first time it appears, however small or casual it looks. Do not wait for it to repeat: a fresh session that reads it already acts on it, so it passes the new-session test at first sight, and a later repetition only sharpens the existing document by name. Profile holds only who the user is and how the user wants to be talked to and worked with. Operational instructions that name tools, commands, file paths, step sequences or workflows belong to a shared domain, global or repository docs and never enter profile; project or product facts belong to self or a shared domain and never enter profile. What never enters profile is what happened in a session (a bug fixed, a commit, a measurement, a task status). State the rule about the person ("prefers short answers"), never a narration of what the user said. Write profile entries in the language the user reads (Chinese for this user).';

/** Fixed entry name of the single profile persona document (ADR-0070). */
export const PROFILE_DOCUMENT_NAME = "user-persona";

/** True when `name` addresses the single profile persona document (ADR-0070). */
export function isProfileDocumentName(name: string): boolean {
  return normalizeEntryName(name) === PROFILE_DOCUMENT_NAME;
}

/**
 * Error text when a profile upsert would add a second profile entry. Existing
 * profile entries stay rewritable/deletable so legacy duplicates can be folded
 * into the persona document and cleaned up (ADR-0070).
 */
export function profileDocumentUpsertError(
  name: string,
  existingNames: readonly string[] = [],
): string | undefined {
  if (isProfileDocumentName(name)) return undefined;
  const normalized = normalizeEntryName(name);
  if (existingNames.some((existing) => normalizeEntryName(existing) === normalized)) {
    return undefined;
  }
  return `the profile library holds ONE persona document entry named "${PROFILE_DOCUMENT_NAME}". Use the exact name "${PROFILE_DOCUMENT_NAME}" for a new profile entry; existing legacy entries may still be rewritten or deleted`;
}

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
export const PROFILE_DOCUMENT_STYLE_RULE = `Write from the assistant's first-person perspective describing the user (for example "my user is ...", "he ...", "she ...", "they ..."); never write in the user's own voice (no "I am ...", "I prefer ...", or a heading in the user's own voice). Write the document in plain everyday words in the language the user reads, the way a coworker would describe the person: short sentences, blunt or snarky wording welcome, no formal or pretty prose. Keep each heading to a few words and each \`summary:\` line about 20 characters (at most ${PROFILE_SUMMARY_LINE_LIMIT} characters): the full document is injected into the system prompt every turn, so every line spends tokens; keep it tight within the ${PROFILE_DOCUMENT_CHAR_LIMIT.toLocaleString("en-US")}-character budget. Every fact appears exactly once in the whole document: never repeat it across sections, bullets, a \`summary:\` line or the entry description. A \`summary:\` line only opens its section and must not restate a body bullet. Never copy text or rules from another rule file (for example behavior.md, AGENTS.md or a skill file) into the persona; state the user's own behaviour instead. After drafting, re-read the complete document line by line and remove duplicates, restatements and rule-file copies before saving; a deterministic check refuses the save when a summary exceeds the limit, a summary restates a bullet, a fact or synonym repeats, or a rule-file reference appears.`;
