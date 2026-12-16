/**
 * Optional model-based memory curation after context compaction. The input is
 * intentionally bounded to the compaction summary plus recent user messages
 * from the current session; the output is validated strictly before any
 * candidate reaches the shared pending queue.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionContext, SessionCompactEvent } from "@earendil-works/pi-coding-agent";
import type { CurateModelConfig } from "./config.js";
import { type CurateMessage, type CurationBaseOptions, queueCurateProposal } from "./curate.js";
import { isValidDomainName } from "./domain-name.js";
import {
  DEFAULT_DESCRIPTION_LIMIT,
  DEFAULT_ENTRY_BODY_LIMIT,
  ENTRY_NAME_LIMIT,
} from "./entry-file.js";
import {
  foldToSingleLine,
  isMemoryCategory,
  MEMORY_CATEGORIES,
  normalizeLineEndings,
} from "./memory.js";
import { resolveActiveDomains } from "./session-domains.js";

export interface ModelCurationProvider {
  /** Send the bounded curation prompt to the configured model and return its text. */
  complete(prompt: string): Promise<string>;
}

export interface ModelCurationValidationOptions {
  readonly activeDomains: readonly string[];
  readonly definedDomains: readonly string[];
  readonly descriptionLimit?: number;
  readonly bodyLimit?: number;
}

export interface ModelCurationPromptInput {
  readonly summary: string;
  readonly recentUserMessages: readonly string[];
  readonly activeDomains: readonly string[];
}

export const MODEL_CURATION_MAX_SUMMARY_CHARS = 6_000;
export const MODEL_CURATION_MAX_RECENT_USER_MESSAGES = 5;
export const MODEL_CURATION_MAX_USER_MESSAGE_CHARS = 1_000;
export const MODEL_CURATION_MAX_RECENT_USER_CHARS = 4_000;

const ALLOWED_CANDIDATE_KEYS = new Set([
  "scope",
  "domain",
  "category",
  "name",
  "description",
  "content",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Extract plain text from a pi user message content value, ignoring non-text blocks. */
function userMessageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      parts.push(block.text);
    }
  }
  return parts.join("\n");
}

/**
 * Read only user-message text from the current session branch, newest-first
 * until the count and character caps are reached, then return chronological
 * order. Assistant replies, tool results and custom messages are ignored.
 */
export function collectRecentUserMessages(branch: readonly unknown[]): string[] {
  const selected: string[] = [];
  let totalChars = 0;
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    if (selected.length >= MODEL_CURATION_MAX_RECENT_USER_MESSAGES) break;
    const entry = branch[index];
    if (!isRecord(entry) || entry.type !== "message") continue;
    const message = entry.message;
    if (!isRecord(message) || message.role !== "user") continue;
    const text = userMessageText(message.content).trim();
    if (text === "") continue;
    const remaining = MODEL_CURATION_MAX_RECENT_USER_CHARS - totalChars;
    if (remaining <= 0) break;
    const bounded = text.slice(0, Math.min(MODEL_CURATION_MAX_USER_MESSAGE_CHARS, remaining));
    selected.push(bounded);
    totalChars += bounded.length;
  }
  return selected.reverse();
}

export function boundCompactionSummary(summary: unknown): string {
  const text = typeof summary === "string" ? summary : "";
  return text.slice(0, MODEL_CURATION_MAX_SUMMARY_CHARS);
}

export function buildModelCurationPrompt(input: ModelCurationPromptInput): string {
  const domains = input.activeDomains.length > 0 ? input.activeDomains.join(", ") : "(none)";
  const recent =
    input.recentUserMessages.length > 0
      ? input.recentUserMessages
          .map((message, index) => `--- recent user message ${index + 1} ---\n${message}`)
          .join("\n")
      : "(none)";
  return [
    "You extract durable long-term memory candidates for pi-dual-mem from a compacted conversation summary and recent user messages.",
    "Return ONLY one JSON object, no markdown, no prose, with this exact shape:",
    '{"candidates":[{"scope":"global"|"domain","domain":"optional shared domain name","category":"preference|architecture|decision|convention|gotcha|workflow|user-profile","name":"...","description":"...","content":"..."}]}',
    "Rules:",
    '- Propose only durable facts or preferences worth remembering long-term; return {"candidates":[]} when nothing qualifies.',
    '- scope "global" is for facts true for the user in every project; scope "domain" is for the current project\'s self domain (omit "domain") or an active shared domain named exactly from the active list.',
    "- Do not propose secrets, passwords, tokens, API keys, or ephemeral task details.",
    `- category must be one of: ${MEMORY_CATEGORIES.join(", ")}.`,
    `- name must be non-empty and <=${ENTRY_NAME_LIMIT} characters; description non-empty and <=200 characters; content non-empty and <=4000 characters.`,
    "- Use only the listed keys in each candidate; omit domain unless targeting a shared domain.",
    `Active shared domains: ${domains}`,
    "Compacted summary:",
    input.summary,
    "Recent user messages:",
    recent,
  ].join("\n");
}

function normalizeOptionalDomain(value: unknown): string | null | { error: string } {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return { error: "domain must be a string when present" };
  const domain = value.trim();
  if (domain === "") return { error: "domain must be non-empty when present" };
  return domain;
}

export function validateModelCurationOutput(
  raw: string,
  options: ModelCurationValidationOptions,
): { ok: true; proposals: import("./curate.js").CurateProposal[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (error) {
    return { ok: false, error: `response is not valid JSON (${errorMessage(error)})` };
  }
  if (!isRecord(parsed)) {
    return { ok: false, error: 'response must be a JSON object with a "candidates" array' };
  }
  if (
    Object.keys(parsed).some((key) => key !== "candidates") ||
    !Array.isArray(parsed.candidates)
  ) {
    return {
      ok: false,
      error: 'response must have exactly one key, "candidates", whose value is an array',
    };
  }
  const descriptionLimit = Math.min(
    options.descriptionLimit ?? DEFAULT_DESCRIPTION_LIMIT,
    DEFAULT_DESCRIPTION_LIMIT,
  );
  const bodyLimit = Math.min(
    options.bodyLimit ?? DEFAULT_ENTRY_BODY_LIMIT,
    DEFAULT_ENTRY_BODY_LIMIT,
  );
  const proposals: import("./curate.js").CurateProposal[] = [];

  for (const [index, candidate] of parsed.candidates.entries()) {
    const label = `candidate ${index + 1}`;
    if (!isRecord(candidate)) {
      return { ok: false, error: `${label} must be an object` };
    }
    const extraKeys = Object.keys(candidate).filter((key) => !ALLOWED_CANDIDATE_KEYS.has(key));
    if (extraKeys.length > 0) {
      return { ok: false, error: `${label} has unknown keys: ${extraKeys.join(", ")}` };
    }
    if (candidate.scope !== "global" && candidate.scope !== "domain") {
      return { ok: false, error: `${label} scope must be "global" or "domain"` };
    }
    if (typeof candidate.category !== "string" || !isMemoryCategory(candidate.category)) {
      return {
        ok: false,
        error: `${label} category must be one of ${MEMORY_CATEGORIES.join(", ")}`,
      };
    }
    const rawDomain = normalizeOptionalDomain(candidate.domain);
    if (typeof rawDomain === "object" && rawDomain !== null) {
      return { ok: false, error: `${label} ${rawDomain.error}` };
    }
    let domain: string | undefined;
    if (candidate.scope === "global") {
      if (rawDomain !== null) {
        return { ok: false, error: `${label} scope "global" must not set domain` };
      }
    } else if (rawDomain !== null) {
      if (!isValidDomainName(rawDomain)) {
        return { ok: false, error: `${label} has an invalid shared domain name "${rawDomain}"` };
      }
      if (
        !options.definedDomains.includes(rawDomain) ||
        !options.activeDomains.includes(rawDomain)
      ) {
        return {
          ok: false,
          error: `${label} names a shared domain that is not defined and active: "${rawDomain}"`,
        };
      }
      domain = rawDomain;
    }
    if (typeof candidate.name !== "string") {
      return { ok: false, error: `${label} name must be a string` };
    }
    const name = foldToSingleLine(candidate.name).trim();
    if (name === "" || name.length > ENTRY_NAME_LIMIT) {
      return {
        ok: false,
        error: `${label} name must be non-empty and <=${ENTRY_NAME_LIMIT} characters`,
      };
    }
    if (typeof candidate.description !== "string") {
      return { ok: false, error: `${label} description must be a string` };
    }
    const description = foldToSingleLine(candidate.description).trim();
    if (description === "" || description.length > descriptionLimit) {
      return {
        ok: false,
        error: `${label} description must be non-empty and <=${descriptionLimit} characters`,
      };
    }
    if (typeof candidate.content !== "string") {
      return { ok: false, error: `${label} content must be a string` };
    }
    const content = normalizeLineEndings(candidate.content).trim();
    if (content === "" || content.length > bodyLimit) {
      return {
        ok: false,
        error: `${label} content must be non-empty and <=${bodyLimit} characters`,
      };
    }
    proposals.push({
      scope: candidate.scope,
      ...(domain !== undefined ? { domain } : {}),
      category: candidate.category,
      name,
      description,
      content,
      evidence: content,
    });
  }
  return { ok: true, proposals };
}

export interface RunModelCurationOptions extends CurationBaseOptions {
  readonly event: SessionCompactEvent;
  readonly provider: ModelCurationProvider;
}

export interface RunModelCurationResult {
  readonly messages: readonly CurateMessage[];
  readonly warnings: readonly string[];
}

/** Default provider backed by pi's model registry, using only the configured model. */
export function createPiModelCurationProvider(
  ctx: ExtensionContext,
  modelConfig: CurateModelConfig,
): ModelCurationProvider {
  return {
    async complete(prompt: string): Promise<string> {
      const registry = ctx.modelRegistry;
      if (registry === undefined) throw new Error("pi model registry is unavailable");
      const model = registry.find(modelConfig.provider, modelConfig.id);
      if (model === undefined) {
        throw new Error(`configured model ${modelConfig.provider}/${modelConfig.id} was not found`);
      }
      if (!registry.hasConfiguredAuth(model)) {
        throw new Error(
          `no authentication configured for ${modelConfig.provider}/${modelConfig.id}`,
        );
      }
      const response = await registry.complete(
        model,
        {
          messages: [
            {
              role: "user",
              content: [{ type: "text", text: prompt }],
              timestamp: Date.now(),
            },
          ],
        },
        { cacheRetention: "none" },
      );
      const parts: string[] = [];
      for (const item of response.content) {
        if (item.type === "text") parts.push(item.text);
      }
      return parts.join("\n");
    },
  };
}

export async function runModelCuration(
  options: RunModelCurationOptions,
): Promise<RunModelCurationResult> {
  const { ctx, config, event, provider } = options;
  const messages: CurateMessage[] = [];
  const warnings: string[] = [];
  if ((config.curate?.model ?? null) === null) return { messages, warnings };
  const activeDomains = resolveActiveDomains(config, options.sessionDomains);
  const definedDomains = Object.keys(config.domainDefinitions);
  const summary = boundCompactionSummary(event.compactionEntry?.summary);
  let branch: readonly unknown[] = [];
  try {
    branch = ctx.sessionManager.getBranch();
  } catch {
    branch = [];
  }
  const recentUserMessages = collectRecentUserMessages(branch);
  const prompt = buildModelCurationPrompt({
    summary,
    recentUserMessages,
    activeDomains,
  });
  let raw = "";
  try {
    raw = await provider.complete(prompt);
  } catch (error) {
    const warning = `Model curation failed: ${errorMessage(error)}`;
    warnings.push(warning);
    ctx.ui.notify(`[pi-dual-mem] ${warning}`, "warning");
    return { messages, warnings };
  }
  const validated = validateModelCurationOutput(raw, {
    activeDomains,
    definedDomains,
    descriptionLimit: config.descriptionCharLimit,
    bodyLimit: config.entryBodyCharLimit,
  });
  if (!validated.ok) {
    const warning = `Model curation skipped: ${validated.error}`;
    warnings.push(warning);
    ctx.ui.notify(`[pi-dual-mem] ${warning}`, "warning");
    return { messages, warnings };
  }
  for (const proposal of validated.proposals) {
    try {
      const result = await queueCurateProposal(options, proposal, "model");
      if (result.message !== undefined) messages.push(result.message);
    } catch (error) {
      const warning = `Model curation candidate failed: ${errorMessage(error)}`;
      warnings.push(warning);
      ctx.ui.notify(`[pi-dual-mem] ${warning}`, "warning");
    }
  }
  return { messages, warnings };
}
