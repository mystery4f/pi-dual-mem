/**
 * `dual_mem_upsert`: save a new entry or replace an existing one, addressed by
 * name. On an update, `content` may be omitted to keep the stored body; a new
 * entry requires it. `domain` picks the library: omitted or "self" writes the
 * current project's own domain, a shared domain name writes that domain, "global"
 * writes the global library. Errors are returned as `isError` results with the
 * full candidate list, so the model can retry without touching the files.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ChangeLog } from "../changes.js";
import type { DualMemConfig, WritePolicyConfig } from "../config.js";
import { findDocumentedDuplicate } from "../documentation-duplicates.js";
import type { DomainLayout } from "../domain-store.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { type EntryRecord, PROFILE_DOCUMENT_CHAR_LIMIT } from "../entry-file.js";
import {
  type EntryStore,
  findEntryByName,
  normalizeEntryFields,
  normalizeEntryName,
} from "../entry-store.js";
import { describeLocation, upsertEntry } from "../entry-write.js";
import { type PendingSections, previewInjection } from "../injection-budget.js";
import { isProfileDocumentName, PROFILE_DOCUMENT_NAME } from "../library-descriptions.js";
import { resolveLocation } from "../location.js";
import { MEMORY_CATEGORIES, type MemoryCategory } from "../memory.js";
import {
  describeMemoryAdmissionViolation,
  findMemoryAdmissionViolation,
  MEMORY_ADMISSION_DIRECT_GUIDANCE,
} from "../memory-admission.js";
import type { PendingWrites } from "../pending.js";
import { policyScopeFor, writePolicyFor } from "../policy.js";
import {
  findProfileDocumentIssues,
  formatProfileDocumentIssues,
} from "../profile-document-checks.js";
import type { ProvenanceStore } from "../provenance.js";
import { firstLine, MemoryCard } from "../ui/memory-card.js";

export interface UpsertToolDetails {
  readonly ok: boolean;
  readonly location: MemoryLocation;
  readonly category: string;
  readonly name?: string;
  readonly description?: string;
  readonly action?: "added" | "replaced" | "unchanged";
  readonly message: string;
  readonly content?: string;
  readonly candidates?: string[];
  readonly pendingId?: string;
  readonly usage?: number;
  /** Memory failure code (e.g. E_UNSAFE_CONTENT) when ok is false. */
  readonly code?: string;
}

export interface UpsertToolOptions {
  readonly domainStores: DomainStores;
  /** Called after a successful write so the status bar can refresh. */
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
  readonly writePolicy?: WritePolicyConfig | (() => WritePolicyConfig);
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig | undefined;
  /** Domain layout used to project the injection budget before a write (ADR-0108). */
  readonly layout?: DomainLayout;
  readonly pendingWrites?: PendingWrites;
  readonly changeLog?: ChangeLog;
  readonly provenance?: ProvenanceStore;
  /** Pi agent directory whose user instruction files are scanned for documented duplicates. */
  readonly agentDir?: string;
}

type UpsertParams = {
  scope?: "global" | "domain" | "profile";
  domain?: string;
  category: string;
  name: string;
  content?: string;
  description?: string;
};

/** Upsert parameters after an omitted `content` is resolved from the existing entry. */
type ResolvedUpsertParams = UpsertParams & { content: string };

type UpsertResult = {
  content: Array<{ type: "text"; text: string }>;
  details: UpsertToolDetails;
  isError?: boolean;
};

const DOMAIN_DESCRIPTION =
  'Memory domain to write to. Omit or pass "self" for the current project\'s own domain (always available); pass a shared domain name such as "pi-plugin" to write that domain. See the dual-mem-domains section in the system prompt for the declared domains and what belongs in each.';

const UpsertParameters = Type.Object({
  scope: Type.Optional(
    Type.Union([Type.Literal("global"), Type.Literal("domain"), Type.Literal("profile")], {
      description: `"global" only for personal preferences and standards that hold in every project on every machine; "profile" for the person profile library (who the user is and how the user wants things done; admission is eager, see the dual-mem guidance; the profile persona document body is capped at ${PROFILE_DOCUMENT_CHAR_LIMIT} characters); "domain" (default) for domain memory — the current project's own domain or a shared domain picked by the domain parameter.`,
    }),
  ),
  domain: Type.Optional(Type.String({ description: DOMAIN_DESCRIPTION })),
  category: Type.Union(
    MEMORY_CATEGORIES.map((category) => Type.Literal(category)),
    {
      description:
        "Memory category: preference (personal preference), architecture (stack and architecture), decision (stage decisions and decision pointers), convention (code style and conventions), gotcha (bugs and pitfalls), workflow (build, deploy, or test commands).",
    },
  ),
  name: Type.String({
    maxLength: 120,
    description:
      'A short, unique name for the entry; it locates the entry file and appears in the injected index line, e.g. "rtk lint runs in two steps". State the fact, not a note-taking label such as Record, Note or Log.',
  }),
  content: Type.Optional(
    Type.String({
      maxLength: 4000,
      description:
        "The entry body: a timeless, atomic, distilled fact worth carrying across sessions, up to 4,000 characters. State the reusable rule or fact itself; no calendar dates, session narration, evidence sections, provenance, transient filler or note-taking labels (logs, notes and timelines belong in llm-wiki). Required when creating a new entry; omit it when updating an existing entry to keep the current body.",
    }),
  ),
  description: Type.Optional(
    Type.String({
      maxLength: 200,
      description:
        "Optional one-line description shown in the injected index after the name; defaults to the first sentence of the body. It must also pass the new-session test and stay timeless, with no dates or session narration.",
    }),
  ),
});

export function createUpsertTool(options: UpsertToolOptions): ToolDefinition {
  return {
    name: "dual_mem_upsert",
    label: "Save memory",
    description:
      "Save or update a long-term memory entry. Before writing, apply the new-session test: a fresh session that never saw this conversation or repository history must benefit by acting correctly or avoiding a known pitfall. Memory is not a log, note or timeline (those belong in llm-wiki or another note store), and name, description and content must state the timeless fact without calendar dates, capture, commit or issue ids, session narration, provenance or note-taking labels. Call this when you find a valuable personal coding preference (global), a durable fact about the current project (self), a durable fact about the person profile (profile), or subject knowledge that belongs to a declared shared domain (domain). Pick the store before writing: subject knowledge never goes to global, and a repo fact never goes to a shared domain. Writes are addressed by a short name, not by substring. When updating an existing entry, content may be omitted to keep its current body; a new entry requires content.",
    parameters: UpsertParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as {
        scope?: "global" | "domain" | "profile";
        domain?: string;
        category?: string;
        name?: string;
        content?: string;
        description?: string;
      };
      return new MemoryCard(
        {
          toolName: "dual_mem_upsert",
          scope: cardScope(params),
          category: params.category,
          summary: [
            `Name: ${params.name ?? firstLine(params.content ?? "")}`,
            ...(params.description?.trim()
              ? [`Description: ${firstLine(params.description)}`]
              : []),
          ],
          expandedDetails: [
            `Content: ${params.content ?? "(not provided)"}`,
            ...(params.domain && params.domain !== "self" ? [`Domain: ${params.domain}`] : []),
          ],
          expanded: context.expanded,
        },
        theme as Theme,
      );
    },
    renderResult(result, renderOptions, theme) {
      const details = result.details as UpsertToolDetails | undefined;
      if (details === undefined) {
        return new MemoryCard(
          {
            toolName: "dual_mem_upsert",
            status: "error",
            statusText: "Not saved",
            summary: ["No result details."],
            expanded: renderOptions.expanded,
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      const statusText = failed
        ? "Not saved"
        : details.pendingId !== undefined
          ? "Awaiting confirmation"
          : details.action === "unchanged"
            ? "No change"
            : details.action === "replaced"
              ? "Updated"
              : "Saved";
      const summary = failed
        ? [details.message]
        : details.pendingId !== undefined
          ? [details.message]
          : [
              `Name: ${details.name ?? ""}`,
              ...(details.description === undefined
                ? []
                : [`Description: ${firstLine(details.description)}`]),
            ];
      const expandedDetails: string[] = [];
      if (failed) {
        expandedDetails.push(`Reason: ${details.message}`);
      } else {
        expandedDetails.push(`Content: ${details.content ?? "(empty)"}`);
      }
      if (details.usage !== undefined) {
        expandedDetails.push(`Index usage: ${details.usage} characters`);
      }
      return new MemoryCard(
        {
          toolName: "dual_mem_upsert",
          scope: details.location,
          category: details.category,
          status: failed ? "error" : details.pendingId !== undefined ? "pending" : "success",
          statusText,
          summary,
          candidates: failed ? details.candidates : undefined,
          expandedDetails,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      params: UpsertParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<UpsertResult> {
      const activeConfig = options.ensureConfig?.();
      const location = resolveLocation(params);
      const resolved = await options.domainStores.resolve(ctx, location);
      if (!resolved.ok) {
        return {
          content: [{ type: "text", text: resolved.message }],
          details: {
            ok: false,
            location,
            category: params.category,
            name: params.name,
            message: resolved.message,
            candidates: resolved.candidates,
            content: params.content,
          },
          isError: true,
        };
      }

      const policy = writePolicyFor(
        typeof options.writePolicy === "function" ? options.writePolicy() : options.writePolicy,
        location,
      );
      if (policy === "off") {
        return failureResult(
          location,
          params.category,
          `Memory writes are disabled for this library (writePolicy=off). The memory was unchanged.`,
          undefined,
          params.name,
          params.content,
        );
      }
      if (location === "profile" && !isProfileDocumentName(params.name)) {
        return failureResult(
          location,
          params.category,
          `Memory refused [E_PROFILE_DOCUMENT_NAME]: The profile library holds ONE persona document entry named "${PROFILE_DOCUMENT_NAME}". Upsert scope=profile using the exact name "${PROFILE_DOCUMENT_NAME}" to update that document; any other name for scope profile is refused.`,
          undefined,
          params.name,
          params.content,
        );
      }

      const withContent = await resolveUpsertContent(resolved.value.store, location, params);
      if (!withContent.ok) return withContent.result;
      const fullParams = withContent.params;

      if (location === "profile") {
        const styleIssues = findProfileDocumentIssues({
          body: fullParams.content,
          ...(fullParams.description === undefined ? {} : { description: fullParams.description }),
        });
        if (styleIssues.length > 0) {
          return failureResult(
            location,
            params.category,
            `Memory refused [E_PROFILE_DOCUMENT_STYLE]: The profile persona document repeats facts or copies rule text (${formatProfileDocumentIssues(styleIssues)}). State each fact once, let each summary line only open its section, never copy rule files, and fix these issues before saving.`,
            undefined,
            params.name,
            fullParams.content,
          );
        }
      }
      let admission = findMemoryAdmissionViolation(fullParams);
      if (admission?.field === "name") {
        const normalizedName = normalizeEntryFields({
          name: fullParams.name,
          description: fullParams.description,
          body: fullParams.content,
        }).name;
        const state = await resolved.value.store.read();
        if (state.entries.some((entry) => entry.name === normalizedName)) {
          admission = findMemoryAdmissionViolation(fullParams, { existingName: true });
        }
      }
      if (admission !== undefined) {
        return failureResult(
          location,
          params.category,
          `Memory refused [E_ADMISSION]: ${describeMemoryAdmissionViolation(admission)}. ${MEMORY_ADMISSION_DIRECT_GUIDANCE}`,
          undefined,
          params.name,
          fullParams.content,
        );
      }

      const documented = await findDocumentedDuplicate(
        ctx.cwd,
        {
          name: fullParams.name,
          ...(fullParams.description === undefined ? {} : { description: fullParams.description }),
          content: fullParams.content,
        },
        options.agentDir === undefined ? {} : { agentDir: options.agentDir },
      );
      if (documented !== undefined) {
        return failureResult(
          location,
          params.category,
          `Memory refused [E_ADMISSION]: content duplicates repository docs at ${documented.path}:${documented.line} (similarity ${documented.similarity.toFixed(2)}). Facts already documented in README, AGENTS.md, docs, user instruction files or the LLM wiki must not be repeated in memory; keep the fact in repository docs, user instruction files or the LLM wiki instead.`,
          undefined,
          params.name,
          fullParams.content,
        );
      }

      if (activeConfig) {
        const overCap = await checkInjectionCap(options, location, fullParams, ctx, activeConfig);
        if (overCap !== undefined) return overCap;
      }
      const perform = (source: "upsert" | "confirm"): Promise<UpsertResult> =>
        performUpsert(resolved.value.store, location, fullParams, options, ctx, source);
      if (policy === "confirm") {
        const pending = options.pendingWrites?.add({
          scope: policyScopeFor(location),
          operation: "upsert",
          origin: "local",
          description: `upsert ${params.category}: ${params.name}`,
          execute: () => perform("confirm"),
        });
        if (pending === undefined) {
          return failureResult(
            location,
            params.category,
            "The write policy is confirm, but the pending queue is unavailable. Nothing was written.",
            undefined,
            params.name,
            fullParams.content,
          );
        }
        const message = `Pending confirmation ${pending.id}: ${describeLocation(location)} memory (${params.category}). Review it in /dual-mem pending.`;
        return {
          content: [{ type: "text", text: message }],
          details: {
            ok: true,
            location,
            category: params.category,
            name: params.name,
            message,
            content: fullParams.content,
            pendingId: pending.id,
          },
        };
      }

      return perform("upsert");
    },
  };
}

function cardScope(params: {
  scope?: "global" | "domain" | "profile";
  domain?: string;
}): MemoryLocation {
  return resolveLocation(params);
}

/**
 * Resolve an omitted `content` from the existing entry so the rest of the
 * pipeline always sees a complete body. A new entry still requires `content`.
 */
async function resolveUpsertContent(
  store: EntryStore,
  location: MemoryLocation,
  params: UpsertParams,
): Promise<{ ok: true; params: ResolvedUpsertParams } | { ok: false; result: UpsertResult }> {
  if (params.content !== undefined) {
    return { ok: true, params: { ...params, content: params.content } };
  }
  const normalizedName = normalizeEntryName(params.name);
  if (normalizedName === "") {
    return {
      ok: false,
      result: failureResult(
        location,
        params.category,
        "Memory refused [E_INVALID]: The entry name must not be empty.",
        undefined,
        params.name,
        undefined,
        "E_INVALID",
      ),
    };
  }
  const state = await store.read();
  const existing = findEntryByName(state.entries, normalizedName);
  if (existing === undefined) {
    return {
      ok: false,
      result: failureResult(
        location,
        params.category,
        `Memory refused [E_INVALID]: content is required when creating a new entry; no entry named "${normalizedName}" exists in ${describeLocation(location)}. Pass content with the entry body, or check the entry name for an update.`,
        undefined,
        params.name,
        undefined,
        "E_INVALID",
      ),
    };
  }
  return { ok: true, params: { ...params, content: existing.body } };
}

async function performUpsert(
  store: EntryStore,
  location: MemoryLocation,
  params: ResolvedUpsertParams,
  options: UpsertToolOptions,
  ctx: ExtensionToolContext,
  source: "upsert" | "confirm",
): Promise<UpsertResult> {
  const category = params.category as MemoryCategory;
  const outcome = await upsertEntry(
    store,
    location,
    {
      name: params.name,
      description: params.description,
      category,
      content: params.content,
    },
    {
      ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
      ...(options.changeLog === undefined ? {} : { changeLog: options.changeLog }),
      source,
      onChanged: async () => {
        await options.onChanged?.(ctx);
      },
    },
  );
  if (!outcome.ok) {
    return failureResult(
      location,
      params.category,
      outcome.message,
      outcome.candidates,
      params.name,
      params.content,
      outcome.code,
    );
  }
  return {
    content: [{ type: "text", text: outcome.message }],
    details: {
      ok: true,
      location,
      category: params.category,
      name: outcome.entry.name,
      description: outcome.entry.description,
      action: outcome.action,
      message: outcome.message,
      content: outcome.entry.body,
      usage: outcome.indexUsage,
    },
  };
}

/**
 * ADR-0108: a write that would push the injected sections over `limits.injection`
 * is refused before the store changes; there is no override flag.
 */
async function checkInjectionCap(
  options: UpsertToolOptions,
  location: MemoryLocation,
  params: ResolvedUpsertParams,
  ctx: ExtensionToolContext,
  config: DualMemConfig,
): Promise<UpsertResult | undefined> {
  if (options.layout === undefined) return undefined;
  const normalized = normalizeEntryFields({
    name: params.name,
    description: params.description,
    body: params.content,
  });
  const stamp = new Date().toISOString();
  const candidate: EntryRecord = {
    name: normalized.name,
    ...(normalized.description === undefined ? {} : { description: normalized.description }),
    type: params.category as MemoryCategory,
    createdAt: stamp,
    modifiedAt: stamp,
    body: normalized.body,
  };
  const put = (list: EntryRecord[]): void => {
    const index = list.findIndex((item) => item.name === candidate.name);
    if (index === -1) list.push(candidate);
    else list[index] = candidate;
  };
  const preview = await previewInjection(options.layout, options.domainStores, ctx, {
    dataDir: config.dataDir,
    injectionCharLimit: config.injectionCharLimit,
    descriptionCharLimit: config.descriptionCharLimit,
    ...(options.provenance === undefined ? {} : { provenance: options.provenance }),
    modify: (state: PendingSections) => {
      if (location === "profile") {
        state.profile.length = 0;
        state.profile.push(candidate);
      } else if (location === "global") put(state.global);
      else if (location === "self") put(state.self);
      else {
        const shared = state.shared.find((domain) => domain.name === location);
        if (shared !== undefined) put(shared.entries);
      }
    },
  });
  const report = preview.content.budget?.report;
  if (report === undefined || report.totalChars <= report.capChars) return undefined;
  const entries = [
    ...preview.state.profile.map((entry) => ({ label: "profile", entry })),
    ...preview.state.global.map((entry) => ({ label: "global", entry })),
    ...preview.state.self.map((entry) => ({ label: "self", entry })),
    ...preview.state.shared.flatMap((domain) =>
      domain.entries.map((entry) => ({ label: `domain ${domain.name}`, entry })),
    ),
  ];
  const heaviest = entries
    .map(({ label, entry }) => ({
      label,
      name: entry.name,
      chars: entry.body.length + (entry.description?.length ?? 0),
    }))
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 3)
    .map(({ label, name, chars }) => `${label}: ${name} (${chars} chars)`)
    .join(", ");
  return failureResult(
    location,
    params.category,
    `Memory refused [E_INJECTION_OVER_CAP]: injected sections would be ${report.totalChars} characters, over limits.injection ${report.capChars} by ${report.totalChars - report.capChars}. Heaviest entries: ${heaviest}. Delete or shorten entries, or raise limits.injection; the store was unchanged.`,
    undefined,
    params.name,
    params.content,
  );
}

function failureResult(
  location: MemoryLocation,
  category: string,
  message: string,
  candidates: readonly string[] | undefined,
  name: string | undefined,
  content: string | undefined,
  code?: string,
): UpsertResult {
  const body =
    candidates && candidates.length > 0
      ? `${message}\nCandidates:\n${candidates.join("\n")}`
      : message;
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: false,
      location,
      category,
      name,
      message,
      content,
      candidates: candidates ? [...candidates] : undefined,
      ...(code === undefined ? {} : { code }),
    },
    isError: true,
  };
}
