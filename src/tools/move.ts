/**
 * `dual_mem_move`: move one uniquely matched entry between any two memory
 * libraries (global, the self domain, or shared domains). This is a separate
 * verb from upsert so a failed move can leave both libraries untouched instead
 * of teaching the model a two-step dance.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */
import type { ExtensionToolContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { type ChangeLog, changeOriginFor, changeTargetFor } from "../changes.js";
import type { WritePolicyConfig } from "../config.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { moveEntryBetween } from "../entry-move.js";
import type { PendingWrites } from "../pending.js";
import { policyScopeFor, writePolicyFor } from "../policy.js";
import type { ProvenanceStore } from "../provenance.js";
import { firstLine, MemoryCard } from "../ui/memory-card.js";
import type { UsageTracker } from "../usage.js";
export interface MoveToolDetails {
  readonly ok: boolean;
  readonly from: MemoryLocation;
  readonly to: MemoryLocation;
  readonly message: string;
  readonly name?: string;
  readonly category?: string;
  readonly content?: string;
  readonly candidates?: string[];
  readonly pendingId?: string;
}

export interface MoveToolOptions {
  readonly domainStores: DomainStores;
  readonly onChanged?: (ctx: ExtensionToolContext) => Promise<void>;
  readonly writePolicy?: WritePolicyConfig | (() => WritePolicyConfig);
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => void;
  readonly pendingWrites?: PendingWrites;
  readonly changeLog?: ChangeLog;
  readonly usage?: UsageTracker;
  readonly provenance?: ProvenanceStore;
}

type MoveParams = { from: MemoryLocation; to: MemoryLocation; name?: string; query?: string };

type MoveResult = {
  content: Array<{ type: "text"; text: string }>;
  details: MoveToolDetails;
  isError?: boolean;
};

const LOCATION_DESCRIPTION =
  'Source library: "profile" (the person profile), "global", "self" (the current project\'s own domain), or a shared domain name such as "pi-plugin". See the dual-mem-domains section in the system prompt.';

const MoveParameters = Type.Object({
  from: Type.String({ description: LOCATION_DESCRIPTION }),
  to: Type.String({
    description: `Destination library; must differ from from. ${LOCATION_DESCRIPTION}`,
  }),
  name: Type.Optional(
    Type.String({ description: "The exact entry name to move. Preferred over query." }),
  ),
  query: Type.Optional(
    Type.String({
      description:
        "A distinctive substring of the entry name, description, or body, used when the exact name is not known. Must match exactly one entry in the source library.",
    }),
  ),
});

export function createMoveTool(options: MoveToolOptions): ToolDefinition {
  return {
    name: "dual_mem_move",
    label: "Move memory",
    description:
      "Move one uniquely matched memory entry between the profile library, the global library, and any memory domain (the current project's own domain or a shared domain), or between two domains. Both libraries are unchanged when the match is missing, ambiguous, or the target rejects the write.",
    parameters: MoveParameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as MoveParams;
      return new MemoryCard(
        {
          toolName: "dual_mem_move",
          scope: cardScope(params),
          matchLabel: "Move",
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
      return new MemoryCard(
        {
          toolName: "dual_mem_move",
          scope: `${describeLocation(details.from)}→${describeLocation(details.to)}`,
          category: details.category,
          matchLabel: "Move",
          status: failed ? "error" : pending ? "pending" : "success",
          statusText,
          summary:
            failed || pending
              ? [details.message]
              : [details.name ?? firstLine(details.content ?? "")],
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
      const from = normalizeLocation(params.from);
      const to = normalizeLocation(params.to);
      if (from === to) {
        return failure(
          params,
          from,
          to,
          "The source and destination libraries must differ. Nothing was moved.",
        );
      }
      const needle = (params.name ?? params.query ?? "").trim();
      if (needle === "") {
        return failure(
          params,
          from,
          to,
          "Pass the entry name, or a query substring to match it by.",
        );
      }
      const resolvedFrom = await options.domainStores.resolve(ctx, from);
      if (!resolvedFrom.ok) {
        return failure(params, from, to, resolvedFrom.message, resolvedFrom.candidates);
      }
      const resolvedTo = await options.domainStores.resolve(ctx, to);
      if (!resolvedTo.ok) {
        return failure(params, from, to, resolvedTo.message, resolvedTo.candidates);
      }

      const policyConfig =
        typeof options.writePolicy === "function" ? options.writePolicy() : options.writePolicy;
      const policies = [writePolicyFor(policyConfig, from), writePolicyFor(policyConfig, to)];
      if (policies.includes("off")) {
        return failure(
          params,
          from,
          to,
          "Memory writes are disabled for one of the libraries (writePolicy=off). Nothing was moved.",
        );
      }

      const perform = (): Promise<MoveResult> =>
        performMove(
          resolvedFrom.value.store,
          resolvedTo.value.store,
          from,
          to,
          needle,
          params.name !== undefined,
          options,
          ctx,
        );
      if (policies.includes("confirm")) {
        const pending = options.pendingWrites?.add({
          scope: policyScopeFor(from),
          operation: "move",
          origin: "local",
          description: `move ${describeLocation(from)}→${describeLocation(to)}: ${firstLine(needle, 80)}`,
          execute: perform,
        });
        if (pending === undefined) {
          return failure(
            params,
            from,
            to,
            "The write policy is confirm, but the pending queue is unavailable. Nothing was moved.",
          );
        }
        const message = `Pending confirmation ${pending.id}: move ${describeLocation(from)}→${describeLocation(to)}. Review it in /dual-mem pending.`;
        return {
          content: [{ type: "text", text: message }],
          details: {
            ok: true,
            from,
            to,
            message,
            pendingId: pending.id,
          },
        };
      }

      return perform();
    },
  };
}

function normalizeLocation(value: string | undefined): MemoryLocation {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" || trimmed === "self" ? "self" : (trimmed as MemoryLocation);
}

function cardScope(params: MoveParams): string {
  return `${normalizeLocation(params.from)}→${normalizeLocation(params.to)}`;
}

function describeLocation(location: MemoryLocation): string {
  return location === "profile"
    ? "profile"
    : location === "global"
      ? "global"
      : location === "self"
        ? "self"
        : location;
}

async function performMove(
  sourceStore: import("../entry-store.js").EntryStore,
  targetStore: import("../entry-store.js").EntryStore,
  from: MemoryLocation,
  to: MemoryLocation,
  needle: string,
  byName: boolean,
  options: MoveToolOptions,
  ctx: ExtensionToolContext,
): Promise<MoveResult> {
  try {
    const result = await moveEntryBetween(sourceStore, targetStore, needle);
    if (!result.ok) {
      return failure(
        params0(from, to, needle, byName),
        from,
        to,
        result.message,
        result.candidates,
      );
    }
    await options.provenance?.move(
      { dir: sourceStore.dir, name: result.value.entry.name },
      { dir: targetStore.dir, name: result.value.entry.name },
    );
    let logNote = "";
    if (options.changeLog !== undefined) {
      try {
        await options.changeLog.append({
          ...changeOriginFor(from),
          operation: "move",
          oldContent: result.value.entry.body,
          newContent: result.value.entry.body,
          oldCategory: result.value.entry.type,
          newCategory: result.value.entry.type,
          ...changeTargetFor(to),
          name: result.value.entry.name,
          oldDescription: result.value.entry.description ?? null,
          newDescription: result.value.entry.description ?? null,
          storePath: sourceStore.dir,
          targetStorePath: targetStore.dir,
        });
      } catch {
        logNote = " The change log could not be written.";
      }
    }
    await options.usage?.moveEntry(sourceStore.dir, targetStore.dir, result.value.entry.name);
    const message = `Moved ${describeLocation(from)} → ${describeLocation(to)}: ${result.value.entry.name} (${result.value.entry.type}). This change takes effect in a new session or after compaction.${logNote}`;
    await options.onChanged?.(ctx).catch(() => {});
    return {
      content: [{ type: "text", text: message }],
      details: {
        ok: true,
        from,
        to,
        message,
        name: result.value.entry.name,
        category: result.value.entry.type,
        content: result.value.entry.body,
      },
    };
  } catch (error) {
    return failure(
      params0(from, to, needle, byName),
      from,
      to,
      `Unexpected error while moving memory: ${String(error)}`,
    );
  }
}

function params0(
  from: MemoryLocation,
  to: MemoryLocation,
  needle: string,
  byName: boolean,
): MoveParams {
  return byName ? { from, to, name: needle } : { from, to, query: needle };
}

function failure(
  _params: MoveParams,
  from: MemoryLocation,
  to: MemoryLocation,
  message: string,
  candidates?: readonly string[],
): MoveResult {
  const body =
    candidates && candidates.length > 0
      ? `${message}\nCandidates:\n${candidates.join("\n")}`
      : message;
  return {
    content: [{ type: "text", text: body }],
    details: {
      ok: false,
      from,
      to,
      message,
      candidates: candidates ? [...candidates] : undefined,
    },
    isError: true,
  };
}
