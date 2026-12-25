/**
 * Shared proposal request parser: reads the common field protocol in the order
 * the proposal tool descriptors request it, and builds the bundle operations.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { BundleOperationInput } from "../bundle-store.js";
import { type DreamRunInput, normalizeDreamDomain } from "../dream-validation.js";
import { isMemoryCategory, MEMORY_CATEGORIES, type MemoryCategory } from "../memory.js";
import { isErrorBox, optionalReasonArg, requireRawArg, requireTrimmedArg } from "./tool-support.js";

export interface EntryScopeArgs {
  readonly scope: "global" | "domain" | "profile";
  readonly domain?: string;
  readonly location: string;
}

export function readEntryScope(
  args: Record<string, unknown>,
  scopeKey: string,
  domainKey: string,
): EntryScopeArgs | { error: string } {
  const rawScope = args[scopeKey];
  if (rawScope !== "global" && rawScope !== "domain" && rawScope !== "profile") {
    return { error: `${scopeKey} must be "global", "domain", or "profile".` };
  }
  const scope: "global" | "domain" | "profile" = rawScope;
  const rawDomainArg = args[domainKey];
  if (rawDomainArg !== undefined && rawDomainArg !== null && typeof rawDomainArg !== "string") {
    return { error: `${domainKey} must be a string when present.` };
  }
  const trimmedDomain = typeof rawDomainArg === "string" ? rawDomainArg.trim() : "";
  if ((scope === "global" || scope === "profile") && trimmedDomain !== "") {
    return { error: `${scopeKey} "${scope}" must not set ${domainKey}.` };
  }
  const rawDomain = normalizeDreamDomain(rawDomainArg);
  if (typeof rawDomain === "object" && rawDomain !== null) {
    return { error: `${domainKey} ${rawDomain.error}.` };
  }
  const domain = rawDomain;
  if (scope === "domain" && (domain === "global" || domain === "profile")) {
    return {
      error: `${domainKey} "${domain}" is reserved for a built-in library and cannot be targeted here.`,
    };
  }
  return {
    scope,
    ...(domain === undefined ? {} : { domain }),
    location: scope === "global" || scope === "profile" ? scope : (domain ?? "self"),
  };
}

/**
 * Shared staging protocol for the proposal-writing tools: one reader parses the
 * common request fields in the order the descriptors call them, and one refusal
 * signal carries either a plain error-box message or the "Proposal refused
 * [CODE]: ..." protocol to stageProposalRequest.
 */
export interface ProposalRequestPayload {
  readonly operations: readonly BundleOperationInput[];
  readonly summary: string;
  readonly reason: string | undefined;
}

export type ProposalRequestSpec = (request: ProposalRequestReader) => ProposalRequestPayload;

export class ProposalRequestRefusal extends Error {}

export class ProposalRequestReader {
  constructor(
    readonly args: Record<string, unknown>,
    readonly input: DreamRunInput,
  ) {}

  scope(scopeKey: string, domainKey: string): EntryScopeArgs {
    return this.unwrap(readEntryScope(this.args, scopeKey, domainKey));
  }

  category(): MemoryCategory {
    const category = this.trimmed("category");
    if (!isMemoryCategory(category)) {
      throw this.refuse(
        "E_INVALID",
        `unknown entry category "${category}"; allowed: ${MEMORY_CATEGORIES.join(", ")}.`,
      );
    }
    return category;
  }

  name(): string {
    return this.trimmed("name");
  }

  description(): string {
    return this.trimmed("description");
  }

  content(): string {
    return this.unwrap(requireRawArg(this.args.content, "content"));
  }

  reason(): string | undefined {
    return this.unwrap(optionalReasonArg(this.args.reason, "operation"));
  }

  refuse(code: string, message: string): ProposalRequestRefusal {
    return new ProposalRequestRefusal(`Proposal refused [${code}]: ${message}`);
  }

  private trimmed(label: string): string {
    return this.unwrap(requireTrimmedArg(this.args[label], label));
  }

  private unwrap<T>(value: T | { error: string }): T {
    if (isErrorBox(value)) throw new ProposalRequestRefusal(value.error);
    return value;
  }
}

export function entryScopeFields(scope: EntryScopeArgs): Pick<EntryScopeArgs, "scope" | "domain"> {
  return {
    scope: scope.scope,
    ...(scope.domain === undefined ? {} : { domain: scope.domain }),
  };
}

export function upsertOperation(
  scope: EntryScopeArgs,
  fields: {
    readonly category: MemoryCategory;
    readonly name: string;
    readonly description: string;
    readonly content: string;
    readonly reason: string | undefined;
  },
): BundleOperationInput {
  return {
    action: "upsert",
    ...entryScopeFields(scope),
    category: fields.category,
    name: fields.name,
    description: fields.description,
    content: fields.content,
    ...(fields.reason === undefined ? {} : { reason: fields.reason }),
  };
}

export function deleteOperation(
  scope: EntryScopeArgs,
  name: string,
  reason: string | undefined,
): BundleOperationInput {
  return {
    action: "delete",
    ...entryScopeFields(scope),
    name,
    ...(reason === undefined ? {} : { reason }),
  };
}

export function createDomainOperation(
  name: string,
  description: string,
  reason: string | undefined,
): BundleOperationInput {
  return {
    action: "create_domain",
    name,
    description,
    ...(reason === undefined ? {} : { reason }),
  };
}

export function updateDomainOperation(
  name: string,
  description: string,
  reason: string | undefined,
): BundleOperationInput {
  return {
    action: "update_domain",
    name,
    description,
    ...(reason === undefined ? {} : { reason }),
  };
}
