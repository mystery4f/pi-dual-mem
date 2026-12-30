/**
 * On-demand guides read by the dream agent through `dream_read_guide`. These
 * hold the conditional long-form rules removed from the always-on dream
 * instructions: the profile persona document format and work-mode feedback.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { DreamRunMode } from "../dream-mode.js";
import { DEFAULT_ENTRY_BODY_LIMIT, PROFILE_DOCUMENT_CHAR_LIMIT } from "../entry-file.js";
import {
  PROFILE_ADMISSION_RULE,
  PROFILE_DOCUMENT_NAME,
  PROFILE_DOCUMENT_SECTIONS,
  PROFILE_DOCUMENT_STYLE_RULE,
  PROFILE_SUMMARY_LINE_LIMIT,
} from "../library-descriptions.js";

export const DREAM_GUIDE_TOPICS = ["profile-document", "work-mode-feedback"] as const;
export type DreamGuideTopic = (typeof DREAM_GUIDE_TOPICS)[number];

export interface DreamGuideLimits {
  readonly bodyLimit?: number;
  readonly mode?: DreamRunMode;
}
/** True when the argument names one of the on-demand dream guide topics. */
export function isDreamGuideTopic(topic: string): topic is DreamGuideTopic {
  return (DREAM_GUIDE_TOPICS as readonly string[]).includes(topic);
}

/** Build the full on-demand guide text for one topic. */
export function buildDreamGuide(topic: DreamGuideTopic, limits: DreamGuideLimits = {}): string {
  const bodyLimit = Math.min(
    limits.bodyLimit ?? DEFAULT_ENTRY_BODY_LIMIT,
    PROFILE_DOCUMENT_CHAR_LIMIT,
  );
  const evidenceScope =
    limits.mode === "light"
      ? "- Mine evidence with dream_search_captures scope=window filtered to kind: user records for current-session statements and examples. What happened in a session is still never a profile fact, only what it reveals about the person."
      : "- Mine evidence with dream_search_captures scope=history filtered to kind: user records for past user statements and examples. What happened in a session is still never a profile fact, only what it reveals about the person.";
  const otherProfileEntries =
    limits.mode === "light"
      ? "- When the profile library holds entries other than the document, leave those entries untouched or fold their durable facts into the document rewrite without proposing deletes; delete proposals are unavailable in light mode."
      : "- When the profile library holds entries other than the document, fold their durable facts into the document rewrite and stage dream_propose_delete for them in the same bundle (still all scope profile, so the bundle follows the same profile write policy), so the library holds one entry over time.";
  switch (topic) {
    case "profile-document":
      return [
        "# Profile document guide",
        "",
        `- ${PROFILE_ADMISSION_RULE}`,
        `- The profile library holds ONE persona document entry named "${PROFILE_DOCUMENT_NAME}", category preference, description a one-line summary, body <= ${bodyLimit} characters; it is not a list of atomic facts.`,
        `- The document is one Markdown document with five sections in this order, each under a short heading of a few words in the language the user reads, covering: ${PROFILE_DOCUMENT_SECTIONS.join("; ")}.`,
        `- Under each heading start with a \`summary: <short line>\` line of a sentence or less (at most ${PROFILE_SUMMARY_LINE_LIMIT} characters) that opens the section, then the section body as short bullets. The whole document is injected into the system prompt every turn, so every line spends tokens.`,
        `- ${PROFILE_DOCUMENT_STYLE_RULE}`,
        `- One fact appears once in the whole document: never repeat it across sections, bullets, a \`summary:\` line or the entry description. A \`summary:\` line only opens its section and must not restate a body bullet. Never copy text or rules from behavior.md, AGENTS.md or a skill into the persona; describe the user's own behaviour. After drafting, re-read the document line by line and remove repeats before saving. A deterministic check refuses the save when a summary exceeds ${PROFILE_SUMMARY_LINE_LIMIT} characters, a summary restates a bullet, a fact or synonym repeats, or a rule-file reference appears.`,
        "- Strictly evidence-based: admit only traits, preferences and behaviour patterns with explicit evidence from profile entries, user statements in captures (kind: user records) or observable behaviour. When evidence is missing, mark the area as insufficient evidence / to be added (rendered in the document's language) with the inference basis or an example; never invent.",
        evidenceScope,
        `- On every dream run that finds new evidence about the person, rewrite the whole document with dream_propose_upsert scope "profile" using the exact name "${PROFILE_DOCUMENT_NAME}" (update by name; never create a second profile entry). A bundle whose operations are all scope profile with this single document upsert follows writePolicy.profile: under auto it is applied directly when you call dream_finish_dream (not staged for review), and under confirm it stays pending until the user confirms it. Compress the prose to stay within the body limit; never overflow it.`,
        otherProfileEntries,
      ].join("\n");
    case "work-mode-feedback":
      return [
        "# Work-mode feedback guide",
        "",
        "- You have a channel to complain about your own working mode: pass workModeComplaints (an optional array of up to 5 short strings) to dream_finish_dream alongside report.",
        "- Use it for concrete obstacles you hit during this run: misleading or missing instructions, tool schemas or limits, truncated results or budgets, context or turn constraints, confusing data layout, or steps that made good proposals harder. Name the obstacle and what would make the job easier.",
        "- Work-mode complaints are written only to the run report and shown to the user for plugin maintenance; they are never stored as memory and never replace proposals. Do not include memory text, user content, captures or secrets; omit the field when the run went smoothly.",
      ].join("\n");
  }
}
