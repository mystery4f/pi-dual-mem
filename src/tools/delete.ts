/**
 * `dual_mem_delete`: delete one entry by a unique substring. Ambiguous and
 * missing matches return the full numbered candidate list and leave the file
 * unchanged, matching upsert's `replaces` contract.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ChangeLog } from "../changes.js";
import type { WritePolicyConfig } from "../config.js";
import type { MemoryScope } from "../memory.js";
import type { PendingWrites } from "../pending.js";
import { MemoryLockTimeoutError, type MemoryStore, MemoryUnavailableError } from "../store.js";
import { firstLine, formatUsage, MemoryCard } from "../ui/memory-card.js";

export interface DeleteToolDetails {
  readonly ok: boolean;
  readonly scope: MemoryScope;
  readonly message: string;
  readonly deleted?: { category: string; content: string };
  readonly candidates?: string[];
  readonly usage?: number;
  readonly charLimit?: number;
  readonly pendingId?: string;
}

export interface DeleteToolOptions {
  readonly globalStore: MemoryStore;
  readonly resolveProjectStore?: (ctx: ExtensionToolContext) => Promise<MemoryStore | undefined>;
  /** Called after a successful write so the status bar can refresh. */
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
  readonly writePolicy?: WritePolicyConfig | (() => WritePolicyConfig);
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => void;
  readonly pendingWrites?: PendingWrites;
  readonly changeLog?: ChangeLog;
}

type DeleteParams = { scope: MemoryScope; query: string };

type DeleteResult = {
  content: Array<{ type: "text"; text: string }>;
  details: DeleteToolDetails;
  isError?: boolean;
};

const DeleteParameters = Type.Object({
  scope: Type.Union([Type.Literal("global"), Type.Literal("project")], {
    description: "Which store to delete from.",
  }),
  query: Type.String({
    description:
      "A distinctive substring from the entry content. Leading/trailing whitespace is ignored; matching is case-sensitive and matches content only.",
  }),
});

export function createDeleteTool(options: DeleteToolOptions): ToolDefinition {
  return {
    name: "dual_mem_delete",
    label: "Delete memory",
    description:
      "Delete one long-term memory entry by a unique substring. If the query matches no entry or several entries, nothing is deleted and the candidates are returned.",
    parameters: DeleteParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as { scope?: MemoryScope; query?: string };
      return new MemoryCard(
        {
          toolName: "dual_mem_delete",
          scope: params.scope,
          matchLabel: "Keyword match",
          summary: [`“${params.query ?? ""}”`],
          expandedDetails: [`Query: ${params.query ?? ""}`],
          expanded: context.expanded,
        },
        theme,
      );
    },
    renderResult(result, renderOptions, theme) {
      const details = result.details as DeleteToolDetails | undefined;
      if (details === undefined) {
        return new MemoryCard(
          {
            toolName: "dual_mem_delete",
            matchLabel: "Keyword match",
            status: "error",
            statusText: "Not deleted",
            summary: ["No result details."],
            expanded: renderOptions.expanded,
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      const pending = details.pendingId !== undefined;
      const expandedDetails: string[] = [];
      if (failed) {
        expandedDetails.push(`Reason: ${details.message}`);
      } else if (details.deleted !== undefined) {
        expandedDetails.push(`Content: ${details.deleted.content}`);
      }
      if (details.usage !== undefined && details.charLimit !== undefined) {
        expandedDetails.push(`Usage: ${formatUsage(details.usage, details.charLimit)}`);
      }
      return new MemoryCard(
        {
          toolName: "dual_mem_delete",
          scope: details.scope,
          matchLabel: "Keyword match",
          category: details.deleted?.category,
          status: failed ? "error" : pending ? "pending" : "success",
          statusText: failed ? "Not deleted" : pending ? "Awaiting confirmation" : "Deleted",
          summary:
            failed || pending ? [details.message] : [firstLine(details.deleted?.content ?? "")],
          candidates: failed ? details.candidates : undefined,
          expandedDetails,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      params: DeleteParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<DeleteResult> {
      options.ensureConfig?.();
      let store: MemoryStore | undefined;
      try {
        store =
          params.scope === "global"
            ? options.globalStore
            : await options.resolveProjectStore?.(ctx);
      } catch (error) {
        return failure(params.scope, `Cannot resolve project memory: ${String(error)}`);
      }
      if (store === undefined) {
        return failure(params.scope, "Project memory is unavailable for this directory.");
      }

      const policyConfig =
        typeof options.writePolicy === "function" ? options.writePolicy() : options.writePolicy;
      const policy = policyConfig?.[params.scope] ?? "auto";
      if (policy === "off") {
        return failure(
          params.scope,
          `Memory writes are disabled for ${params.scope} scope (writePolicy=off). The memory file was unchanged.`,
        );
      }

      const perform = (): Promise<DeleteResult> => performDelete(store, params, options, ctx);
      if (policy === "confirm") {
        const pending = options.pendingWrites?.add({
          scope: params.scope,
          operation: "delete",
          description: `delete ${params.scope}: ${firstLine(params.query, 80)}`,
          execute: perform,
        });
        if (pending === undefined) {
          return failure(
            params.scope,
            "The write policy is confirm, but the pending queue is unavailable. Nothing was deleted.",
          );
        }
        const message = `Pending confirmation ${pending.id}: delete from ${params.scope} memory. Confirm with /dual-mem confirm ${pending.id}.`;
        return {
          content: [{ type: "text", text: message }],
          details: { ok: true, scope: params.scope, message, pendingId: pending.id },
        };
      }

      return perform();
    },
  };
}

async function performDelete(
  store: MemoryStore,
  params: DeleteParams,
  options: DeleteToolOptions,
  ctx: ExtensionToolContext,
): Promise<DeleteResult> {
  try {
    const result = await store.delete(params.query);
    if (!result.ok) {
      return failure(
        params.scope,
        result.message,
        result.candidates,
        result.usage,
        result.charLimit,
      );
    }
    let logNote = "";
    if (options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          scope: params.scope,
          operation: "delete",
          oldContent: result.value.deleted.content,
          newContent: null,
          oldCategory: result.value.deleted.category,
          newCategory: null,
          storePath: store.filePath,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    const message = `Deleted from ${params.scope} memory: - [${result.value.deleted.category}] ${result.value.deleted.content}. ${result.value.usage} / ${result.value.charLimit} characters. This change takes effect in a new session or after compaction.${logNote}`;
    await options.onChanged?.(ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        scope: params.scope,
        message,
        deleted: result.value.deleted,
        usage: result.value.usage,
        charLimit: result.value.charLimit,
      },
    };
  } catch (error) {
    const message =
      error instanceof MemoryUnavailableError || error instanceof MemoryLockTimeoutError
        ? error.message
        : `Unexpected error while deleting memory: ${String(error)}`;
    return failure(params.scope, message);
  }
}

function failure(
  scope: MemoryScope,
  message: string,
  candidates?: readonly string[],
  usage?: number,
  charLimit?: number,
): DeleteResult {
  const body =
    candidates && candidates.length > 0
      ? `${message}\nCandidates:\n${candidates.join("\n")}`
      : message;
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: false,
      scope,
      message,
      candidates: candidates ? [...candidates] : undefined,
      usage,
      charLimit,
    },
    isError: true,
  };
}
