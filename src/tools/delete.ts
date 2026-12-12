/**
 * `dual_mem_delete`: delete one entry by a unique substring. Ambiguous and
 * missing matches return the full numbered candidate list and leave the file
 * unchanged, matching upsert's `replaces` contract.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MemoryLockTimeoutError, type MemoryStore, MemoryUnavailableError } from "../store.js";
import type { MemoryScope } from "./read.js";

export interface DeleteToolDetails {
  readonly ok: boolean;
  readonly scope: MemoryScope;
  readonly message: string;
  readonly deleted?: { category: string; content: string };
  readonly candidates?: string[];
  readonly usage?: number;
  readonly charLimit?: number;
}

export interface DeleteToolOptions {
  readonly globalStore: MemoryStore;
  readonly resolveProjectStore?: (ctx: ExtensionToolContext) => Promise<MemoryStore | undefined>;
  /** Called after a successful write so the status bar can refresh. */
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
}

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
    async execute(
      _toolCallId: string,
      params: { scope: MemoryScope; query: string },
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: DeleteToolDetails;
      isError?: boolean;
    }> {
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
        const message = `Deleted from ${params.scope} memory: - [${result.value.deleted.category}] ${result.value.deleted.content}. ${result.value.usage} / ${result.value.charLimit} characters. This change takes effect in a new session or after compaction.`;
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
    },
  };
}

function failure(
  scope: MemoryScope,
  message: string,
  candidates?: readonly string[],
  usage?: number,
  charLimit?: number,
): { content: Array<{ type: "text"; text: string }>; details: DeleteToolDetails; isError: true } {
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
