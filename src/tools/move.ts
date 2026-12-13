/**
 * `dual_mem_move`: move one uniquely matched entry between the project and
 * global stores. This is a separate verb from upsert so a failed move can
 * leave both files untouched instead of teaching the model a two-step dance.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { ChangeLog } from "../changes.js";
import type { WritePolicyConfig } from "../config.js";
import type { MemoryScope } from "../memory.js";
import { moveEntry } from "../move.js";
import type { PendingWrites } from "../pending.js";
import { MemoryLockTimeoutError, type MemoryStore, MemoryUnavailableError } from "../store.js";
import { firstLine, formatUsage, MemoryCard } from "../ui/memory-card.js";

export interface MoveToolDetails {
  readonly ok: boolean;
  readonly from: MemoryScope;
  readonly to: MemoryScope;
  readonly message: string;
  readonly category?: string;
  readonly content?: string;
  readonly sourceUsage?: number;
  readonly sourceCharLimit?: number;
  readonly targetUsage?: number;
  readonly targetCharLimit?: number;
  readonly candidates?: string[];
  readonly pendingId?: string;
}

export interface MoveToolOptions {
  readonly globalStore: MemoryStore;
  readonly resolveProjectStore?: (ctx: ExtensionToolContext) => Promise<MemoryStore | undefined>;
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
  readonly writePolicy?: WritePolicyConfig | (() => WritePolicyConfig);
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => void;
  readonly pendingWrites?: PendingWrites;
  readonly changeLog?: ChangeLog;
}

type MoveParams = { from: MemoryScope; to: MemoryScope; query: string };

type MoveResult = {
  content: Array<{ type: "text"; text: string }>;
  details: MoveToolDetails;
  isError?: boolean;
};

const MoveParameters = Type.Object({
  from: Type.Union([Type.Literal("global"), Type.Literal("project")], {
    description: "Source memory scope.",
  }),
  to: Type.Union([Type.Literal("global"), Type.Literal("project")], {
    description: "Destination memory scope; must differ from from.",
  }),
  query: Type.String({
    description:
      "A distinctive substring of the entry to move. The match must be unique in the source store.",
  }),
});

export function createMoveTool(options: MoveToolOptions): ToolDefinition {
  return {
    name: "dual_mem_move",
    label: "Move memory",
    description:
      "Move one uniquely matched memory entry from the project scope to the global scope or the reverse. The source and target files are unchanged when the query is ambiguous, missing, or the target is over capacity.",
    parameters: MoveParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as {
        from?: MemoryScope;
        to?: MemoryScope;
        query?: string;
      };
      return new MemoryCard(
        {
          toolName: "dual_mem_move",
          scope:
            params.from === undefined || params.to === undefined
              ? undefined
              : `${params.from}→${params.to}`,
          matchLabel: "Move",
          summary: [`“${params.query ?? ""}”`],
          expandedDetails: [`Query: ${params.query ?? ""}`],
          expanded: context.expanded,
        },
        theme as Theme,
      );
    },
    renderResult(result, renderOptions, theme) {
      const details = result.details as MoveToolDetails | undefined;
      if (details === undefined) {
        return new MemoryCard(
          {
            toolName: "dual_mem_move",
            status: "error",
            statusText: "Not moved",
            summary: ["No result details."],
            expanded: renderOptions.expanded,
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      const pending = details.pendingId !== undefined;
      const statusText = failed ? "Not moved" : pending ? "Awaiting confirmation" : "Moved";
      const expandedDetails: string[] = [];
      if (failed) {
        expandedDetails.push(`Reason: ${details.message}`);
      } else if (details.content !== undefined) {
        expandedDetails.push(`Content: ${details.content}`);
      }
      if (details.sourceUsage !== undefined && details.sourceCharLimit !== undefined) {
        expandedDetails.push(
          `Source store: ${formatUsage(details.sourceUsage, details.sourceCharLimit)}`,
        );
      }
      if (details.targetUsage !== undefined && details.targetCharLimit !== undefined) {
        expandedDetails.push(
          `Target store: ${formatUsage(details.targetUsage, details.targetCharLimit)}`,
        );
      }
      return new MemoryCard(
        {
          toolName: "dual_mem_move",
          scope: `${details.from}→${details.to}`,
          category: details.category,
          matchLabel: "Move",
          status: failed ? "error" : pending ? "pending" : "success",
          statusText,
          summary: failed || pending ? [details.message] : [firstLine(details.content ?? "")],
          candidates: failed ? details.candidates : undefined,
          expandedDetails,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      params: MoveParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<MoveResult> {
      options.ensureConfig?.();
      if (params.from === params.to) {
        return failure(params, "The source and destination scopes must differ. Nothing was moved.");
      }
      let sourceStore: MemoryStore | undefined;
      let targetStore: MemoryStore | undefined;
      try {
        sourceStore =
          params.from === "global" ? options.globalStore : await options.resolveProjectStore?.(ctx);
        targetStore =
          params.to === "global" ? options.globalStore : await options.resolveProjectStore?.(ctx);
      } catch (error) {
        return failure(params, `Cannot resolve project memory: ${String(error)}`);
      }
      if (sourceStore === undefined || targetStore === undefined) {
        return failure(params, "Project memory is unavailable for this directory.");
      }

      const policyConfig =
        typeof options.writePolicy === "function" ? options.writePolicy() : options.writePolicy;
      const policies = [policyConfig?.[params.from] ?? "auto", policyConfig?.[params.to] ?? "auto"];
      if (policies.includes("off")) {
        return failure(
          params,
          "Memory writes are disabled for one of the scopes (writePolicy=off). Nothing was moved.",
        );
      }

      const perform = (): Promise<MoveResult> =>
        performMove(sourceStore, targetStore, params, options, ctx);
      if (policies.includes("confirm")) {
        const pending = options.pendingWrites?.add({
          scope: params.from,
          operation: "move",
          description: `move ${params.from}→${params.to}: ${firstLine(params.query, 80)}`,
          execute: perform,
        });
        if (pending === undefined) {
          return failure(
            params,
            "The write policy is confirm, but the pending queue is unavailable. Nothing was moved.",
          );
        }
        const message = `Pending confirmation ${pending.id}: move ${params.from}→${params.to}. Confirm with /dual-mem confirm ${pending.id}.`;
        return {
          content: [{ type: "text", text: message }],
          details: {
            ok: true,
            from: params.from,
            to: params.to,
            message,
            pendingId: pending.id,
          },
        };
      }

      return perform();
    },
  };
}

async function performMove(
  sourceStore: MemoryStore,
  targetStore: MemoryStore,
  params: MoveParams,
  options: MoveToolOptions,
  ctx: ExtensionToolContext,
): Promise<MoveResult> {
  try {
    const result = await moveEntry(sourceStore, targetStore, params.query);
    if (!result.ok) {
      return failure(params, result.message, result.candidates);
    }
    let logNote = "";
    if (options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          scope: params.from,
          operation: "move",
          oldContent: result.value.entry.content,
          newContent: result.value.entry.content,
          oldCategory: result.value.entry.category,
          newCategory: result.value.entry.category,
          targetScope: params.to,
          storePath: sourceStore.filePath,
          targetStorePath: targetStore.filePath,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    const message = `Moved ${params.from} → ${params.to} memory (${result.value.entry.category}): ${result.value.entry.content}${logNote}`;
    await options.onChanged?.(ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        from: params.from,
        to: params.to,
        message,
        category: result.value.entry.category,
        content: result.value.entry.content,
        sourceUsage: result.value.sourceUsage,
        sourceCharLimit: result.value.sourceCharLimit,
        targetUsage: result.value.targetUsage,
        targetCharLimit: result.value.targetCharLimit,
      },
    };
  } catch (error) {
    const message =
      error instanceof MemoryUnavailableError || error instanceof MemoryLockTimeoutError
        ? error.message
        : `Unexpected error while moving memory: ${String(error)}`;
    return failure(params, message);
  }
}

function failure(params: MoveParams, message: string, candidates?: readonly string[]): MoveResult {
  const body =
    candidates && candidates.length > 0
      ? `${message}\nCandidates:\n${candidates.join("\n")}`
      : message;
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: false,
      from: params.from,
      to: params.to,
      message,
      candidates: candidates ? [...candidates] : undefined,
    },
    isError: true,
  };
}
