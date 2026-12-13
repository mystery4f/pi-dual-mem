/**
 * `dual_mem_upsert`: save a new entry or replace an existing one in place.
 * Errors are returned as `isError` results with the full candidate list, so the
 * model can retry with a more distinctive phrase without touching the file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ChangeLog } from "../changes.js";
import type { WritePolicyConfig } from "../config.js";
import { MEMORY_CATEGORIES, type MemoryCategory, type MemoryScope } from "../memory.js";
import type { PendingWrites } from "../pending.js";
import { MemoryLockTimeoutError, type MemoryStore, MemoryUnavailableError } from "../store.js";
import { firstLine, formatUsage, MemoryCard } from "../ui/memory-card.js";

export interface UpsertToolDetails {
  readonly ok: boolean;
  readonly scope: MemoryScope;
  readonly category: string;
  readonly action?: "added" | "replaced" | "unchanged";
  readonly message: string;
  readonly content?: string;
  readonly replaces?: string;
  readonly usage?: number;
  readonly charLimit?: number;
  readonly candidates?: string[];
  readonly pendingId?: string;
}

export interface UpsertToolOptions {
  readonly globalStore: MemoryStore;
  /** Resolve the project store for the call context's cwd. */
  readonly resolveProjectStore?: (ctx: ExtensionToolContext) => Promise<MemoryStore | undefined>;
  /** Called after a successful write so the status bar can refresh. */
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
  readonly writePolicy?: WritePolicyConfig | (() => WritePolicyConfig);
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => void;
  readonly pendingWrites?: PendingWrites;
  readonly changeLog?: ChangeLog;
}

type UpsertParams = {
  scope: MemoryScope;
  category: string;
  content: string;
  replaces?: string;
};

type UpsertResult = {
  content: Array<{ type: "text"; text: string }>;
  details: UpsertToolDetails;
  isError?: boolean;
};

const UpsertParameters = Type.Object({
  scope: Type.Union([Type.Literal("global"), Type.Literal("project")], {
    description:
      "Memory scope: 'global' only for personal preferences and standards that hold in every project on every machine; 'project' for architecture, conventions, and business context specific to the current repository.",
  }),
  category: Type.Union(
    MEMORY_CATEGORIES.map((category) => Type.Literal(category)),
    {
      description:
        "Memory category: preference (personal preference), architecture (stack and architecture), decision (stage decisions and decision pointers), convention (code style and conventions), gotcha (bugs and pitfalls), workflow (build, deploy, or test commands).",
    },
  ),
  content: Type.String({
    maxLength: 500,
    description:
      "A distilled, atomic memory. Keep it concise and factual; no transient conversation filler.",
  }),
  replaces: Type.Optional(
    Type.String({
      description:
        "Optional. If this memory replaces or corrects an existing entry, provide a distinctive keyword or phrase from the old entry. Leading/trailing whitespace is ignored; matching is case-sensitive and matches content only.",
    }),
  ),
});

export function createUpsertTool(options: UpsertToolOptions): ToolDefinition {
  return {
    name: "dual_mem_upsert",
    label: "Save memory",
    description:
      "Save or update a long-term memory. Call this when you find a valuable personal coding preference (global) or a current codebase's architecture, decisions, conventions, gotchas, or workflows (project).",
    parameters: UpsertParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as {
        scope?: MemoryScope;
        category?: string;
        content?: string;
        replaces?: string;
      };
      return new MemoryCard(
        {
          toolName: "dual_mem_upsert",
          scope: params.scope,
          category: params.category,
          summary: [firstLine(params.content ?? "")],
          expandedDetails: [
            `Content: ${params.content ?? "(empty)"}`,
            ...(params.replaces ? [`Replaces: ${params.replaces}`] : []),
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
          : [firstLine(details.content ?? "")];
      const expandedDetails: string[] = [];
      if (failed) {
        expandedDetails.push(`Reason: ${details.message}`);
      } else {
        expandedDetails.push(`Content: ${details.content ?? "(empty)"}`);
        if (details.replaces !== undefined) expandedDetails.push(`Replaces: ${details.replaces}`);
      }
      if (details.usage !== undefined && details.charLimit !== undefined) {
        expandedDetails.push(`Usage: ${formatUsage(details.usage, details.charLimit)}`);
      }
      return new MemoryCard(
        {
          toolName: "dual_mem_upsert",
          scope: details.scope,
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
      options.ensureConfig?.();
      const store =
        params.scope === "global" ? options.globalStore : await options.resolveProjectStore?.(ctx);
      if (store === undefined) {
        return {
          content: [
            {
              type: "text",
              text: "Project memory is unavailable for this directory; the memory file was not changed.",
            },
          ],
          details: {
            ok: false,
            scope: params.scope,
            category: params.category,
            message: "Project memory is unavailable for this directory.",
            content: params.content,
            replaces: params.replaces,
          },
          isError: true,
        };
      }

      const policyConfig =
        typeof options.writePolicy === "function" ? options.writePolicy() : options.writePolicy;
      const policy = policyConfig?.[params.scope] ?? "auto";
      if (policy === "off") {
        return failureResult(
          params.scope,
          params.category,
          `Memory writes are disabled for ${params.scope} scope (writePolicy=off). The memory file was unchanged.`,
          undefined,
          undefined,
          undefined,
          params.content,
          params.replaces,
        );
      }

      const perform = (): Promise<UpsertResult> => performUpsert(store, params, options, ctx);
      if (policy === "confirm") {
        const pending = options.pendingWrites?.add({
          scope: params.scope,
          operation: "upsert",
          description: `upsert ${params.category}: ${firstLine(params.content)}`,
          execute: perform,
        });
        if (pending === undefined) {
          return failureResult(
            params.scope,
            params.category,
            "The write policy is confirm, but the pending queue is unavailable. Nothing was written.",
            undefined,
            undefined,
            undefined,
            params.content,
            params.replaces,
          );
        }
        const message = `Pending confirmation ${pending.id}: ${params.scope} memory (${params.category}). Confirm with /dual-mem confirm ${pending.id}.`;
        return {
          content: [{ type: "text", text: message }],
          details: {
            ok: true,
            scope: params.scope,
            category: params.category,
            message,
            content: params.content,
            replaces: params.replaces,
            pendingId: pending.id,
          },
        };
      }

      return perform();
    },
  };
}

async function performUpsert(
  store: MemoryStore,
  params: UpsertParams,
  options: UpsertToolOptions,
  ctx: ExtensionToolContext,
): Promise<UpsertResult> {
  const category = params.category as MemoryCategory;
  try {
    const result = await store.upsert({
      category,
      content: params.content,
      replaces: params.replaces,
    });
    if (!result.ok) {
      return failureResult(
        params.scope,
        params.category,
        result.message,
        result.candidates,
        result.usage,
        result.charLimit,
        params.content,
        params.replaces,
      );
    }
    let logNote = "";
    if (result.value.action !== "unchanged" && options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          scope: params.scope,
          operation: "upsert",
          oldContent: result.value.previous?.content ?? null,
          newContent: result.value.entry.content,
          oldCategory: result.value.previous?.category ?? null,
          newCategory: result.value.entry.category,
          storePath: store.filePath,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    const suffix =
      result.value.action === "unchanged"
        ? "Already saved; no changes written."
        : "This change takes effect in a new session or after compaction.";
    const message = `${result.value.action === "unchanged" ? "Unchanged" : result.value.action === "added" ? "Saved" : "Updated"} in ${params.scope} memory (${params.category}). ${result.value.usage} / ${result.value.charLimit} characters. ${suffix}${logNote}`;
    await options.onChanged?.(ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        scope: params.scope,
        category: params.category,
        action: result.value.action,
        message,
        content: params.content,
        replaces: params.replaces,
        usage: result.value.usage,
        charLimit: result.value.charLimit,
      },
    };
  } catch (error) {
    const message =
      error instanceof MemoryUnavailableError || error instanceof MemoryLockTimeoutError
        ? error.message
        : `Unexpected error while saving memory: ${String(error)}`;
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: false,
        scope: params.scope,
        category: params.category,
        message,
        content: params.content,
        replaces: params.replaces,
      },
      isError: true,
    };
  }
}

function failureResult(
  scope: MemoryScope,
  category: string,
  message: string,
  candidates: readonly string[] | undefined,
  usage: number | undefined,
  charLimit: number | undefined,
  content: string,
  replaces: string | undefined,
): UpsertResult {
  const body =
    candidates && candidates.length > 0
      ? `${message}\nCandidates:\n${candidates.join("\n")}`
      : message;
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: false,
      scope,
      category,
      message,
      content,
      replaces,
      usage,
      charLimit,
      candidates: candidates ? [...candidates] : undefined,
    },
    isError: true,
  };
}
