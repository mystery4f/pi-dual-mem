/**
 * `dual_mem_delete`: delete one entry by exact name, or by a unique substring
 * of name, description, or body when the name is not known. Ambiguous and missing matches
 * return the full numbered candidate list and leave the files unchanged.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type ChangeLog, changeOriginFor } from "../changes.js";
import type { WritePolicyConfig } from "../config.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import type { EntryStore } from "../entry-store.js";
import { resolveLocation } from "../location.js";
import type { PendingWrites } from "../pending.js";
import { policyScopeFor, writePolicyFor } from "../policy.js";
import type { ProvenanceStore } from "../provenance.js";
import { firstLine, MemoryCard } from "../ui/memory-card.js";
import type { UsageTracker } from "../usage.js";

export interface DeleteToolDetails {
  readonly ok: boolean;
  readonly location: MemoryLocation;
  readonly message: string;
  readonly deleted?: { name: string; category: string; body: string };
  readonly candidates?: string[];
  readonly pendingId?: string;
}

export interface DeleteToolOptions {
  readonly domainStores: DomainStores;
  /** Called after a successful write so the status bar can refresh. */
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
  readonly writePolicy?: WritePolicyConfig | (() => WritePolicyConfig);
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => void;
  readonly pendingWrites?: PendingWrites;
  readonly changeLog?: ChangeLog;
  readonly usage?: UsageTracker;
  readonly provenance?: ProvenanceStore;
}

type DeleteParams = { scope?: "global" | "domain"; domain?: string; name?: string; query?: string };

type DeleteResult = {
  content: Array<{ type: "text"; text: string }>;
  details: DeleteToolDetails;
  isError?: boolean;
};

const DeleteParameters = Type.Object({
  scope: Type.Optional(
    Type.Union([Type.Literal("global"), Type.Literal("domain")], {
      description:
        '"global" for the global library; "domain" (default) for domain memory picked by the domain parameter.',
    }),
  ),
  domain: Type.Optional(
    Type.String({
      description:
        'Memory domain to delete from. Omit or pass "self" for the current project\'s own domain; pass a shared domain name for that domain. See the dual-mem-domains section in the system prompt.',
    }),
  ),
  name: Type.Optional(
    Type.String({
      description:
        'The exact entry name to delete, e.g. "rtk lint runs in two steps". Preferred over query.',
    }),
  ),
  query: Type.Optional(
    Type.String({
      description:
        "A distinctive substring of the entry name, description, or body, used when the exact name is not known. Must match exactly one entry.",
    }),
  ),
});

export function createDeleteTool(options: DeleteToolOptions): ToolDefinition {
  return {
    name: "dual_mem_delete",
    label: "Delete memory",
    description:
      "Delete one long-term memory entry. Pass the exact entry name when you know it, otherwise a distinctive substring. If the match is missing or ambiguous, nothing is deleted and the candidates are returned.",
    parameters: DeleteParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as DeleteParams;
      return new MemoryCard(
        {
          toolName: "dual_mem_delete",
          scope: resolveLocation(params),
          matchLabel: params.name !== undefined ? "Name match" : "Keyword match",
          summary: [`“${params.name ?? params.query ?? ""}”`],
          expandedDetails: [
            ...(params.name !== undefined ? [`Name: ${params.name}`] : []),
            ...(params.query !== undefined ? [`Query: ${params.query}`] : []),
          ],
          expanded: context.expanded,
        },
        theme as Theme,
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
        expandedDetails.push(`Content: ${details.deleted.body}`);
      }
      return new MemoryCard(
        {
          toolName: "dual_mem_delete",
          scope: details.location,
          matchLabel: "Name match",
          category: details.deleted?.category,
          status: failed ? "error" : pending ? "pending" : "success",
          statusText: failed ? "Not deleted" : pending ? "Awaiting confirmation" : "Deleted",
          summary:
            failed || pending
              ? [details.message]
              : [details.deleted?.name ?? firstLine(details.deleted?.body ?? "")],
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
      const location = resolveLocation(params);
      const needle = (params.name ?? params.query ?? "").trim();
      if (needle === "") {
        return failure(location, "Pass the entry name, or a query substring to match it by.");
      }
      const resolved = await options.domainStores.resolve(ctx, location);
      if (!resolved.ok) {
        return failure(location, resolved.message, resolved.candidates);
      }

      const policy = writePolicyFor(
        typeof options.writePolicy === "function" ? options.writePolicy() : options.writePolicy,
        location,
      );
      if (policy === "off") {
        return failure(
          location,
          "Memory writes are disabled for this library (writePolicy=off). The memory was unchanged.",
        );
      }

      const perform = (): Promise<DeleteResult> =>
        performDelete(
          resolved.value.store,
          location,
          needle,
          params.name !== undefined,
          options,
          ctx,
        );
      if (policy === "confirm") {
        const pending = options.pendingWrites?.add({
          scope: policyScopeFor(location),
          operation: "delete",
          origin: "local",
          description: `delete from ${describeLocation(location)}: ${firstLine(needle, 80)}`,
          execute: perform,
        });
        if (pending === undefined) {
          return failure(
            location,
            "The write policy is confirm, but the pending queue is unavailable. Nothing was deleted.",
          );
        }
        const message = `Pending confirmation ${pending.id}: delete from ${describeLocation(location)}. Review it in /dual-mem pending.`;
        return {
          content: [{ type: "text", text: message }],
          details: { ok: true, location, message, pendingId: pending.id },
        };
      }

      return perform();
    },
  };
}

function describeLocation(location: MemoryLocation): string {
  return location === "global"
    ? "global memory"
    : location === "self"
      ? "the self domain"
      : `domain ${location}`;
}

async function performDelete(
  store: EntryStore,
  location: MemoryLocation,
  needle: string,
  byName: boolean,
  options: DeleteToolOptions,
  ctx: ExtensionToolContext,
): Promise<DeleteResult> {
  try {
    const result = await store.delete(needle);
    if (!result.ok) {
      const prefix = byName ? "" : "";
      return failure(location, `${prefix}${result.message}`, result.candidates);
    }
    await options.provenance?.remove({ dir: store.dir, name: result.value.deleted.name });
    let logNote = "";
    if (options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          ...changeOriginFor(location),
          operation: "delete",
          oldContent: result.value.deleted.body,
          newContent: null,
          oldCategory: result.value.deleted.type,
          newCategory: null,
          name: result.value.deleted.name,
          oldDescription: result.value.deleted.description ?? null,
          newDescription: null,
          storePath: store.dir,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    await options.usage?.deleteEntry(store.dir, result.value.deleted.name);
    const message = `Deleted from ${describeLocation(location)}: ${result.value.deleted.name}. This change takes effect in a new session or after compaction.${logNote}`;
    await options.onChanged?.(ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        location,
        message,
        deleted: {
          name: result.value.deleted.name,
          category: result.value.deleted.type,
          body: result.value.deleted.body,
        },
      },
    };
  } catch (error) {
    return failure(location, `Unexpected error while deleting memory: ${String(error)}`);
  }
}

function failure(
  location: MemoryLocation,
  message: string,
  candidates?: readonly string[],
): DeleteResult {
  const body =
    candidates && candidates.length > 0
      ? `${message}\nCandidates:\n${candidates.join("\n")}`
      : message;
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: false,
      location,
      message,
      candidates: candidates ? [...candidates] : undefined,
    },
    isError: true,
  };
}
