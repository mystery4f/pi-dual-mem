/**
 * `dual_mem_upsert`: save a new entry or replace an existing one in place.
 * Errors are returned as `isError` results with the full candidate list, so the
 * model can retry with a more distinctive phrase without touching the file.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { MEMORY_CATEGORIES } from "../memory.js";
import { MemoryLockTimeoutError, type MemoryStore, MemoryUnavailableError } from "../store.js";

export type MemoryScope = "global" | "project";

export interface UpsertToolDetails {
  readonly ok: boolean;
  readonly scope: MemoryScope;
  readonly category: string;
  readonly action?: "added" | "replaced" | "unchanged";
  readonly message: string;
  readonly usage?: number;
  readonly charLimit?: number;
  readonly candidates?: string[];
}

export interface UpsertToolOptions {
  readonly globalStore: MemoryStore;
  /** Resolve the project store for the call context's cwd. */
  readonly resolveProjectStore?: (ctx: ExtensionToolContext) => Promise<MemoryStore | undefined>;
  /** Called after a successful write so the status bar can refresh. */
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
}

const UpsertParameters = Type.Object({
  scope: Type.Union([Type.Literal("global"), Type.Literal("project")], {
    description:
      "Memory scope: 'global' for personal development preferences and standards shared across all repositories; 'project' for architecture, conventions, and business context specific to the current repository.",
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
    async execute(
      _toolCallId: string,
      params: { scope: MemoryScope; category: string; content: string; replaces?: string },
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: UpsertToolDetails;
      isError?: boolean;
    }> {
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
          },
          isError: true,
        };
      }

      const category = params.category as (typeof MEMORY_CATEGORIES)[number];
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
          );
        }
        const suffix =
          result.value.action === "unchanged"
            ? "Already saved; no changes written."
            : "This change takes effect in a new session or after compaction.";
        const message = `${result.value.action === "unchanged" ? "Unchanged" : result.value.action === "added" ? "Saved" : "Updated"} in ${params.scope} memory (${params.category}). ${result.value.usage} / ${result.value.charLimit} characters. ${suffix}`;
        await options.onChanged?.(ctx).catch(() => {});
        return {
          content: [{ type: "text", text: message }],
          details: {
            ok: true,
            scope: params.scope,
            category: params.category,
            action: result.value.action,
            message,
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
          details: { ok: false, scope: params.scope, category: params.category, message },
          isError: true,
        };
      }
    },
  };
}

function failureResult(
  scope: MemoryScope,
  category: string,
  message: string,
  candidates: readonly string[] | undefined,
  usage: number | undefined,
  charLimit: number | undefined,
): { content: Array<{ type: "text"; text: string }>; details: UpsertToolDetails; isError: true } {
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
      usage,
      charLimit,
      candidates: candidates ? [...candidates] : undefined,
    },
    isError: true,
  };
}
