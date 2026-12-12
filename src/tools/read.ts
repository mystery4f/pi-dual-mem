/**
 * `dual_mem_read`: read one or both memory stores. The text result is grouped
 * by the fixed category order and carries the current usage, so the model can
 * decide whether to update an existing entry instead of adding a duplicate.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { formatEntry, type MemoryEntry, sortEntriesForInjection } from "../memory.js";
import { type MemoryStore, MemoryUnavailableError } from "../store.js";

export type MemoryScope = "global" | "project";

export interface ReadStoreSummary {
  readonly scope: MemoryScope;
  readonly path: string;
  readonly entries: MemoryEntry[];
  readonly usage: number;
  readonly charLimit: number;
  readonly invalid: number;
  readonly error?: string;
}

export interface ReadToolDetails {
  readonly ok: boolean;
  readonly scope: MemoryScope | "both";
  readonly stores: ReadStoreSummary[];
  readonly message: string;
}

export interface ReadToolOptions {
  readonly globalStore: MemoryStore;
  readonly resolveProjectStore?: (ctx: ExtensionToolContext) => Promise<MemoryStore | undefined>;
}

const ReadParameters = Type.Object({
  scope: Type.Optional(
    Type.Union([Type.Literal("global"), Type.Literal("project")], {
      description:
        "Which store to read. Omit to read both global and project stores for the current repository.",
    }),
  ),
});

export function createReadTool(options: ReadToolOptions): ToolDefinition {
  return {
    name: "dual_mem_read",
    label: "Read memory",
    description:
      "Read long-term memory entries. Use this before saving or updating a related fact, to avoid duplicates and to route the fact to the correct scope.",
    parameters: ReadParameters,
    async execute(
      _toolCallId: string,
      params: { scope?: MemoryScope },
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionToolContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: ReadToolDetails;
      isError?: boolean;
    }> {
      const requested = params.scope ?? "both";
      const summaries: ReadStoreSummary[] = [];
      if (requested === "global" || requested === "both") {
        summaries.push(await readStore("global", options.globalStore));
      }
      if (requested === "project" || requested === "both") {
        const projectStore = await resolveProject(options, ctx);
        if (projectStore === undefined) {
          summaries.push({
            scope: "project",
            path: "",
            entries: [],
            usage: 0,
            charLimit: 0,
            invalid: 0,
            error: "Project memory is unavailable for this directory.",
          });
        } else {
          summaries.push(await readStore("project", projectStore));
        }
      }

      const sections = summaries.map(renderSummary);
      const message = sections.join("\n\n");
      const hasUsableStore = summaries.some((summary) => summary.error === undefined);
      return {
        content: [{ type: "text", text: message }],
        details: {
          ok: hasUsableStore,
          scope: requested,
          stores: summaries,
          message,
        },
        ...(hasUsableStore ? {} : { isError: true }),
      };
    },
  };
}

async function resolveProject(
  options: ReadToolOptions,
  ctx: ExtensionToolContext,
): Promise<MemoryStore | undefined> {
  try {
    return await options.resolveProjectStore?.(ctx);
  } catch {
    return undefined;
  }
}

async function readStore(scope: MemoryScope, store: MemoryStore): Promise<ReadStoreSummary> {
  try {
    const state = await store.read();
    return {
      scope,
      path: state.path,
      entries: state.entries,
      usage: state.usage,
      charLimit: state.charLimit,
      invalid: state.invalid.length,
    };
  } catch (error) {
    return {
      scope,
      path: store.filePath,
      entries: [],
      usage: 0,
      charLimit: store.charLimit,
      invalid: 0,
      error:
        error instanceof MemoryUnavailableError
          ? error.message
          : `Cannot read ${store.filePath}: ${String(error)}`,
    };
  }
}

function renderSummary(summary: ReadStoreSummary): string {
  const label = summary.scope === "global" ? "Global memory" : "Project memory";
  if (summary.error !== undefined) return `${label}: unavailable (${summary.error})`;
  const percentage =
    summary.charLimit === 0 ? 0 : Math.round((summary.usage / summary.charLimit) * 1000) / 10;
  const header = `${label} (${summary.path}) — ${summary.entries.length} entries, ${summary.usage}/${summary.charLimit} characters (${percentage}%)`;
  const body =
    summary.entries.length === 0
      ? "(empty)"
      : sortEntriesForInjection(summary.entries)
          .map((entry) => formatEntry(entry))
          .join("\n");
  const invalid =
    summary.invalid > 0 ? `\nInvalid lines: ${summary.invalid} (run /memory status)` : "";
  return `${header}\n${body}${invalid}`;
}
