/**
 * Dream model-output validation: strict candidate parsing, executor result
 * validation, context-window checks and the executor error type. The legacy
 * JSON candidate parser (`validateDreamOutput` / `validateDreamResult`) is
 * @test-only; production runs stage proposal bundles through the dream tools.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ProposalBundle } from "./bundle-store.js";
import type { CaptureRecord } from "./capture-store.js";
import { isValidDomainName } from "./domain-name.js";
import { DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS, type DreamCheckpoint } from "./dream-journal.js";
import type { DreamRunMode } from "./dream-mode.js";
import {
  DREAM_MAX_REASON_CHARS,
  DREAM_MAX_REPORT_CHARS,
  type DreamDeterministicFindings,
  type DreamDomainSnapshot,
  type DreamLibrarySnapshot,
  type DreamSteerOutcome,
} from "./dream-prompt.js";
import { ENTRY_NAME_LIMIT, PROFILE_DOCUMENT_CHAR_LIMIT } from "./entry-file.js";
import { profileTargetIssue, resolveEntryLimits } from "./entry-rules.js";
import { errorMessage } from "./errors.js";
import { isProfileDocumentName } from "./library-descriptions.js";
import { isMemoryCategory, MEMORY_CATEGORIES, type MemoryCategory } from "./memory.js";
import {
  findProfileDocumentIssues,
  formatProfileDocumentIssues,
} from "./profile-document-checks.js";
import type { ProvisionalCandidate } from "./provisional-store.js";
import type { QuarantineRecord } from "./quarantine.js";
import type { RejectionFeedback } from "./review-store.js";

export const DREAM_MAX_CANDIDATES = 10;

export interface DreamUpsertProposal {
  readonly action: "upsert";
  readonly scope: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly category: MemoryCategory;
  readonly name: string;
  readonly description: string;
  readonly content: string;
  readonly reason?: string;
}

export interface DreamDeleteProposal {
  readonly action: "delete";
  readonly scope: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly name: string;
  readonly reason?: string;
}

export type DreamProposal = DreamUpsertProposal | DreamDeleteProposal;

/** Compact snapshot of the last finished dream shown to the agent context tool. */
export interface DreamLastRunSnapshot {
  readonly outcome: string;
  readonly finishedAt?: string;
  readonly model?: string;
  readonly error?: string;
  readonly reportPath?: string;
  readonly domains?: readonly string[];
}

export interface DreamRunInput {
  readonly projectKey: string;
  readonly projectRoot: string;
  /** Pi agent directory whose user instruction files are searchable docs. */
  readonly agentDir?: string;
  readonly request?: string;
  readonly mode?: DreamRunMode;
  readonly history: readonly CaptureRecord[];
  readonly window: readonly CaptureRecord[];
  readonly windowIds: ReadonlySet<string>;
  readonly total: number;
  readonly outsideWindow: number;
  readonly unreadable: number;
  readonly libraries: readonly DreamLibrarySnapshot[];
  readonly findings: DreamDeterministicFindings;
  readonly activeDomains: readonly string[];
  readonly definedDomains: readonly string[];
  readonly candidateSummaries: readonly ProvisionalCandidate[];
  readonly checkpoint: DreamCheckpoint;
  readonly descriptionLimit?: number;
  readonly bodyLimit?: number;
  readonly contextWindow?: number;
  readonly captureWindow?: number;
  /** All defined shared domains with descriptions/stats (for prompt and tools). */
  readonly domainCatalog?: readonly DreamDomainSnapshot[];
  /** Full active provisional candidate pool (pending + refused). */
  readonly candidates?: readonly ProvisionalCandidate[];
  /** Pending and refused proposal bundles already persisted for this project. */
  readonly proposalBundles?: readonly ProposalBundle[];
  /** Recent sanitized user rejections and policy refusals for this project. */
  readonly recentRejections?: readonly RejectionFeedback[];
  /** Quarantine records from the data directory, when readable. */
  readonly quarantine?: readonly QuarantineRecord[];
  /** Capture ids still present in the active records directory. */
  readonly activeCaptureIds?: ReadonlySet<string>;
  readonly indexCharLimit?: number;
  readonly injectionCharLimit?: number;
  /** Last finished dream state for this project, when available. */
  readonly lastDream?: DreamLastRunSnapshot;
}

export interface DreamExecutorResult {
  readonly report: string;
  readonly proposals: readonly DreamProposal[];
  /** Pending bundles already persisted by the dream proposal tools. */
  readonly proposalBundles?: readonly ProposalBundle[];
  /** Optional workflow friction complaints surfaced to the user in the report, never stored as memory. */
  readonly workModeComplaints?: readonly string[];
  /** Operator steers admitted during the run, with whether each landed before the answer. */
  readonly steers?: readonly DreamSteerOutcome[];
  /** Measured work accumulated across attempts; set by the durable turn. */
  readonly cost?: import("./dream-run-records.js").DreamRunCost;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Shared scope-domain normalization for legacy JSON validation and dream proposal tools. */
export function normalizeDreamDomain(value: unknown): string | undefined | { error: string } {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return { error: "domain must be a string when present" };
  const domain = value.trim();
  if (domain === "" || domain === "self") return undefined;
  return domain;
}

function optionalReason(value: unknown, label: string): string | undefined | { error: string } {
  if (value === undefined) return undefined;
  if (typeof value !== "string") return { error: `${label} reason must be a string when present` };
  const reason = value.trim();
  if (reason.length > DREAM_MAX_REASON_CHARS) {
    return { error: `${label} reason must be <=${DREAM_MAX_REASON_CHARS} characters` };
  }
  return reason === "" ? undefined : reason;
}

export interface DreamValidationOptions {
  readonly activeDomains: readonly string[];
  readonly definedDomains: readonly string[];
  readonly libraries: readonly DreamLibrarySnapshot[];
  readonly descriptionLimit?: number;
  readonly bodyLimit?: number;
}

function resolveProposalLocation(
  scope: "global" | "domain" | "profile",
  domain: string | undefined,
  options: DreamValidationOptions,
  label: string,
): string | undefined | { error: string } {
  if (scope === "global") {
    if (domain !== undefined) return { error: `${label} scope "global" must not set domain` };
    return "global";
  }
  if (scope === "profile") {
    if (domain !== undefined) return { error: `${label} scope "profile" must not set domain` };
    return "profile";
  }
  if (domain === undefined) return "self";
  if (!isValidDomainName(domain)) {
    return { error: `${label} has an invalid shared domain name "${domain}"` };
  }
  if (!options.definedDomains.includes(domain) || !options.activeDomains.includes(domain)) {
    return {
      error: `${label} domain "${domain}" is not a defined and active shared domain`,
    };
  }
  return domain;
}

/** @test-only Legacy JSON candidate parser kept for unit and scripted-executor tests. */
export function validateDreamOutput(
  raw: string,
  options: DreamValidationOptions,
): { ok: true; report: string; proposals: DreamProposal[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.trim());
  } catch (error) {
    return { ok: false, error: `response is not valid JSON (${errorMessage(error)})` };
  }
  if (!isRecord(parsed)) {
    return {
      ok: false,
      error: 'response must be a JSON object with "report" and optional "candidates"',
    };
  }
  const topKeys = Object.keys(parsed);
  const hasCandidates = topKeys.includes("candidates");
  const extraTopKeys = topKeys.filter((key) => key !== "report" && key !== "candidates");
  if (
    !topKeys.includes("report") ||
    typeof parsed.report !== "string" ||
    extraTopKeys.length > 0 ||
    (hasCandidates && !Array.isArray(parsed.candidates))
  ) {
    return {
      ok: false,
      error:
        'response must have "report" (string) and optional "candidates" (array), with no other keys',
    };
  }
  const candidates: readonly unknown[] = hasCandidates
    ? (parsed.candidates as readonly unknown[])
    : [];
  const report = parsed.report.trim();
  if (report === "") return { ok: false, error: "report must be non-empty" };
  if (report.length > DREAM_MAX_REPORT_CHARS) {
    return { ok: false, error: `report must be <=${DREAM_MAX_REPORT_CHARS} characters` };
  }
  if (candidates.length > DREAM_MAX_CANDIDATES) {
    return {
      ok: false,
      error: `candidates must contain at most ${DREAM_MAX_CANDIDATES} items`,
    };
  }
  const { descriptionLimit, bodyLimit } = resolveEntryLimits(options);
  const proposals: DreamProposal[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const label = `candidate ${index + 1}`;
    if (!isRecord(candidate)) return { ok: false, error: `${label} must be an object` };
    const action = candidate.action;
    if (action !== "upsert" && action !== "delete") {
      return { ok: false, error: `${label} action must be "upsert" or "delete"` };
    }
    const allowedKeys =
      action === "upsert"
        ? new Set([
            "action",
            "scope",
            "domain",
            "category",
            "name",
            "description",
            "content",
            "reason",
          ])
        : new Set(["action", "scope", "domain", "name", "reason"]);
    const extraKeys = Object.keys(candidate).filter((key) => !allowedKeys.has(key));
    if (extraKeys.length > 0) {
      return { ok: false, error: `${label} has unknown keys: ${extraKeys.join(", ")}` };
    }
    if (
      candidate.scope !== "global" &&
      candidate.scope !== "domain" &&
      candidate.scope !== "profile"
    ) {
      return { ok: false, error: `${label} scope must be "global", "domain", or "profile"` };
    }
    const scope = candidate.scope;
    const rawDomain = normalizeDreamDomain(candidate.domain);
    if (typeof rawDomain === "object" && rawDomain !== null) {
      return { ok: false, error: `${label} ${rawDomain.error}` };
    }
    const domain = rawDomain;
    const location = resolveProposalLocation(scope, domain, options, label);
    if (typeof location === "object") return { ok: false, error: location.error };
    const reason = optionalReason(candidate.reason, label);
    if (typeof reason === "object") return { ok: false, error: reason.error };
    if (typeof candidate.name !== "string" || candidate.name.trim() === "") {
      return { ok: false, error: `${label} name must be a non-empty string` };
    }
    const name = candidate.name.trim();
    if (name.length > ENTRY_NAME_LIMIT) {
      return { ok: false, error: `${label} name must be <=${ENTRY_NAME_LIMIT} characters` };
    }
    if (action === "delete") {
      const target = options.libraries.find((library) => library.location === location);
      if (target === undefined || !target.entries.some((entry) => entry.name === name)) {
        return {
          ok: false,
          error: `${label} delete target "${name}" does not exist in library ${location}`,
        };
      }
      proposals.push({
        action: "delete",
        scope,
        ...(domain === undefined ? {} : { domain }),
        name,
        ...(reason === undefined ? {} : { reason }),
      });
      continue;
    }
    if (scope === "profile") {
      const profile = options.libraries.find((library) => library.location === "profile");
      const profileError = profileTargetIssue(
        name,
        profile?.entries.map((entry) => entry.name) ?? [],
      );
      if (profileError !== undefined) {
        return { ok: false, error: `${label} profile upsert refused: ${profileError}.` };
      }
    }
    if (typeof candidate.category !== "string" || !isMemoryCategory(candidate.category)) {
      return {
        ok: false,
        error: `${label} category must be one of ${MEMORY_CATEGORIES.join(", ")}`,
      };
    }
    if (typeof candidate.description !== "string" || candidate.description.trim() === "") {
      return { ok: false, error: `${label} description must be a non-empty string` };
    }
    const description = candidate.description.trim();
    if (description.length > descriptionLimit) {
      return {
        ok: false,
        error: `${label} description must be <=${descriptionLimit} characters`,
      };
    }
    if (typeof candidate.content !== "string" || candidate.content.trim() === "") {
      return { ok: false, error: `${label} content must be a non-empty string` };
    }
    const content = candidate.content.trim();
    const scopeBodyLimit =
      scope === "profile" ? Math.min(bodyLimit, PROFILE_DOCUMENT_CHAR_LIMIT) : bodyLimit;
    if (content.length > scopeBodyLimit) {
      return { ok: false, error: `${label} content must be <=${scopeBodyLimit} characters` };
    }
    if (scope === "profile" && isProfileDocumentName(name)) {
      const styleIssues = findProfileDocumentIssues({ body: content, description });
      if (styleIssues.length > 0) {
        return {
          ok: false,
          error: `${label} profile document style refused: ${formatProfileDocumentIssues(styleIssues)}`,
        };
      }
    }
    proposals.push({
      action: "upsert",
      scope,
      ...(domain === undefined ? {} : { domain }),
      category: candidate.category,
      name,
      description,
      content,
      ...(reason === undefined ? {} : { reason }),
    });
  }
  return { ok: true, report, proposals };
}

export type DreamExecutorStage = "provider" | "validation" | "context" | "timeout";

export class DreamExecutorError extends Error {
  readonly stage: DreamExecutorStage;
  readonly cost?: import("./dream-run-records.js").DreamRunCost;
  readonly retryable: boolean;

  constructor(
    stage: DreamExecutorStage,
    message: string,
    cost?: import("./dream-run-records.js").DreamRunCost,
    options?: { readonly retryable?: boolean },
  ) {
    super(message);
    this.name = "DreamExecutorError";
    this.stage = stage;
    if (cost !== undefined) this.cost = cost;
    this.retryable = options?.retryable !== false;
  }
}

export interface DreamOutputLimits {
  readonly descriptionLimit?: number;
  readonly bodyLimit?: number;
}

/** Throw a context-stage DreamExecutorError when the assembled prompt plus system instructions exceeds the model window. */
export function assertDreamPromptFitsContext(
  prompt: string,
  contextWindow?: number,
  extraChars = 0,
): void {
  if (contextWindow === undefined || contextWindow <= 0) return;
  const estimated = prompt.length + extraChars + DREAM_CONTEXT_OUTPUT_RESERVE_TOKENS;
  if (estimated <= contextWindow) return;
  throw new DreamExecutorError(
    "context",
    "dream prompt is too large for model context window: estimated " +
      estimated +
      " tokens exceeds contextWindow " +
      contextWindow +
      "; use a larger-window model",
  );
}

/** @test-only Validate raw legacy JSON model output and throw validation-stage errors. */
export function validateDreamResult(
  raw: string,
  input: DreamRunInput,
  limits: DreamOutputLimits = {},
): DreamExecutorResult {
  const validated = validateDreamOutput(raw, {
    activeDomains: input.activeDomains,
    definedDomains: input.definedDomains,
    libraries: input.libraries,
    ...(limits.descriptionLimit === undefined
      ? input.descriptionLimit === undefined
        ? {}
        : { descriptionLimit: input.descriptionLimit }
      : { descriptionLimit: limits.descriptionLimit }),
    ...(limits.bodyLimit === undefined
      ? input.bodyLimit === undefined
        ? {}
        : { bodyLimit: input.bodyLimit }
      : { bodyLimit: limits.bodyLimit }),
  });
  if (!validated.ok) throw new DreamExecutorError("validation", validated.error);
  return { report: validated.report, proposals: validated.proposals };
}
