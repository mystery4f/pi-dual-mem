/**
 * `dual_mem_list_memories`: list every memory entry in the global library and
 * every active domain with its metadata: category, name, description, created
 * and updated timestamps, and the entry file path. Bodies stay out of the
 * listing; read one with `dual_mem_read` by name.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { DualMemConfig } from "../config.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { defaultDescription } from "../entry-file.js";
import { formatDate } from "../format-date.js";
import { MemoryCard } from "../ui/memory-card.js";

export interface ListedMemory {
  readonly location: MemoryLocation;
  readonly name: string;
  readonly type: string;
  readonly description: string;
  readonly createdAt?: string;
  readonly modifiedAt?: string;
  readonly file: string;
}

export interface MemoryListLibrary {
  readonly location: MemoryLocation;
  readonly path: string;
  readonly entries: ListedMemory[];
  readonly invalid: number;
  readonly error?: string;
}

export interface ListMemoriesDetails {
  readonly ok: boolean;
  readonly libraries: MemoryListLibrary[];
  readonly message: string;
}

export interface ListMemoriesOptions {
  readonly domainStores: DomainStores;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
}

const Parameters = Type.Object({});

export function createListMemoriesTool(options: ListMemoriesOptions): ToolDefinition {
  return {
    name: "dual_mem_list_memories",
    label: "List memories",
    description:
      "List every memory entry in the global library and every active domain with its category, name, description, created and updated timestamps, and source file. Use it when the user asks for a memory list or when entry dates matter; use dual_mem_read to read one entry's full body.",
    parameters: Parameters,
    renderShell: "self",
    renderCall(_args, theme, context) {
      return new MemoryCard(
        {
          toolName: "dual_mem_list_memories",
          scope: "all",
          summary: ["List memories"],
          expanded: context.expanded,
        },
        theme as Theme,
      );
    },
    renderResult(result, renderOptions, theme) {
      const details = result.details as ListMemoriesDetails | undefined;
      if (details === undefined) {
        return new MemoryCard(
          {
            toolName: "dual_mem_list_memories",
            status: "error",
            statusText: "List failed",
            summary: ["No result details."],
            expanded: renderOptions.expanded,
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      const summary = details.libraries.map((library) => {
        if (library.error !== undefined)
          return `${library.location} · unavailable: ${library.error}`;
        const count = `${library.entries.length} ${library.entries.length === 1 ? "entry" : "entries"}`;
        const invalid = library.invalid > 0 ? ` · ${library.invalid} invalid files` : "";
        return `${library.location} · ${count}${invalid}`;
      });
      const expandedDetails = details.libraries.flatMap((library) => {
        if (library.error !== undefined)
          return [`${library.location}: unavailable (${library.error})`];
        const lines =
          library.entries.length === 0
            ? ["(empty)"]
            : library.entries.flatMap((entry) => renderEntry(entry).split("\n"));
        return [`${library.location} (${library.path})`, ...lines];
      });
      return new MemoryCard(
        {
          toolName: "dual_mem_list_memories",
          scope: "all",
          status: failed ? "error" : "success",
          statusText: failed ? "List failed" : "Listed",
          summary,
          expandedDetails,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      _params: Record<string, never>,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: ListMemoriesDetails;
      isError?: boolean;
    }> {
      options.ensureConfig?.();
      const libraries: MemoryListLibrary[] = [];
      for (const { location, store } of await options.domainStores.resolveAll(ctx)) {
        try {
          const state = await store.read();
          libraries.push({
            location,
            path: state.path,
            entries: state.entries.map((entry) => {
              const file = (entry as typeof entry & { file: string }).file;
              return {
                location,
                name: entry.name,
                type: entry.type,
                description: entry.description ?? defaultDescription(entry.body),
                ...(entry.createdAt === undefined ? {} : { createdAt: entry.createdAt }),
                ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
                file,
              };
            }),
            invalid: state.invalid.length,
          });
        } catch (error) {
          libraries.push({
            location,
            path: store.dir,
            entries: [],
            invalid: 0,
            error: `Cannot read ${store.dir}: ${String(error)}`,
          });
        }
      }
      const message = libraries.map(renderLibrary).join("\n\n");
      const hasUsableLibrary = libraries.some((library) => library.error === undefined);
      return {
        content: [{ type: "text", text: message }],
        details: { ok: hasUsableLibrary, libraries, message },
        ...(hasUsableLibrary ? {} : { isError: true }),
      };
    },
  };
}

function renderLibrary(library: MemoryListLibrary): string {
  const label =
    library.location === "global"
      ? "Global memory"
      : library.location === "self"
        ? "This project (self domain)"
        : `Domain ${library.location}`;
  if (library.error !== undefined) return `${label}: unavailable (${library.error})`;
  const count = `${library.entries.length} ${library.entries.length === 1 ? "entry" : "entries"}`;
  const invalid = library.invalid > 0 ? `, ${library.invalid} invalid files` : "";
  const header = `${label} (${library.path}) — ${count}${invalid}`;
  const body =
    library.entries.length === 0 ? "(empty)" : library.entries.map(renderEntry).join("\n");
  return `${header}\n${body}`;
}

function renderEntry(entry: ListedMemory): string {
  const created = formatDate(entry.createdAt) ?? entry.createdAt ?? "unknown";
  const updated = formatDate(entry.modifiedAt) ?? entry.modifiedAt ?? created;
  return `- [${entry.type}] ${entry.name} — ${entry.description} (created ${created} · updated ${updated})`;
}
