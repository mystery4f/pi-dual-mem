/**
 * `dual_mem_list_memories`: list memory entries in the global library and
 * active domains with their metadata: category, name, description, created
 * and updated timestamps, and the entry file path. Filters narrow by library,
 * category, or a case-insensitive text match. Bodies stay out of the listing;
 * read one with `dual_mem_read` by name.
 *
 * @author mystery4f <40482524+mystery4f@users.noreply.github.com>
 */

import type { ExtensionContext, Theme, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import type { DualMemConfig } from "../config.js";
import type { DomainStores, MemoryLocation } from "../domain-stores.js";
import { defaultDescription } from "../entry-file.js";
import type { EntryStore } from "../entry-store.js";
import { formatDate } from "../format-date.js";
import { MEMORY_CATEGORIES, type MemoryCategory } from "../memory.js";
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
  readonly totalEntries: number;
  readonly invalid: number;
  readonly error?: string;
}

export interface ListMemoriesFilters {
  readonly scope?: "global" | "domain";
  readonly domain?: string;
  readonly category?: MemoryCategory;
  readonly query?: string;
}

export interface ListMemoriesDetails {
  readonly ok: boolean;
  readonly libraries: MemoryListLibrary[];
  readonly message: string;
  readonly filters: ListMemoriesFilters;
}

export interface ListMemoriesOptions {
  readonly domainStores: DomainStores;
  /** Resolve deferred settings before the first action. */
  readonly ensureConfig?: () => DualMemConfig;
}

type ListMemoriesParams = {
  scope?: "global" | "domain";
  domain?: string;
  category?: MemoryCategory;
  query?: string;
};

const DOMAIN_DESCRIPTION =
  'Which domain to list. Omit or pass "self" for the current project\'s own domain; pass a shared domain name for that domain. Used when scope is "domain".';

const CategorySchema = Type.Union(
  MEMORY_CATEGORIES.map((category) => Type.Literal(category)),
  { description: "Only list entries of this category." },
);

const Parameters = Type.Object({
  scope: Type.Optional(
    Type.Union([Type.Literal("global"), Type.Literal("domain")], {
      description:
        'Omit to list the global library and every active domain. "global" lists only the global library; "domain" lists the domain named by the domain parameter.',
    }),
  ),
  domain: Type.Optional(Type.String({ description: DOMAIN_DESCRIPTION })),
  category: Type.Optional(CategorySchema),
  query: Type.Optional(
    Type.String({
      description:
        "Only list entries whose name, description, or body contains this text (case-insensitive).",
    }),
  ),
});

export function createListMemoriesTool(options: ListMemoriesOptions): ToolDefinition {
  return {
    name: "dual_mem_list_memories",
    label: "List memories",
    description:
      "List memory entries in the global library and every active domain with their category, name, description, created and updated timestamps, and source file. Optionally filter by scope/domain, category, or a case-insensitive text query. Use it when the user asks for a memory list or when entry dates matter; use dual_mem_read to read one entry's full body.",
    parameters: Parameters,
    renderShell: "self",
    renderCall(args, theme, context) {
      const params = args as ListMemoriesParams;
      const scope =
        params.scope === undefined
          ? "all"
          : params.scope === "global"
            ? "global"
            : params.domain?.trim() || "self";
      return new MemoryCard(
        {
          toolName: "dual_mem_list_memories",
          scope,
          category: params.category,
          summary: [params.query === undefined ? "List memories" : `Query: ${params.query}`],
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
          },
          theme,
        );
      }
      const failed = details.ok === false || result.isError === true;
      const filters = details.filters;
      const scope =
        filters.scope === undefined
          ? "all"
          : filters.scope === "global"
            ? "global"
            : filters.domain?.trim() || "self";
      const summary = renderCardLines(details);
      if (failed && summary.length === 0) summary.push(details.message);
      return new MemoryCard(
        {
          toolName: "dual_mem_list_memories",
          scope,
          category: filters.category,
          status: failed ? "error" : "success",
          statusText: failed ? "List failed" : "Listed",
          summary,
          expanded: renderOptions.expanded,
        },
        theme,
      );
    },
    async execute(
      _toolCallId: string,
      rawParams: ListMemoriesParams,
      _signal: AbortSignal | undefined,
      _onUpdate: unknown,
      ctx: ExtensionContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: ListMemoriesDetails;
      isError?: boolean;
    }> {
      options.ensureConfig?.();
      const params = rawParams ?? {};
      const filters: ListMemoriesFilters = {
        ...(params.scope === undefined ? {} : { scope: params.scope }),
        ...(params.domain === undefined ? {} : { domain: params.domain }),
        ...(params.category === undefined ? {} : { category: params.category }),
        ...(params.query === undefined ? {} : { query: params.query }),
      };
      const selected = await selectLibraries(options.domainStores, ctx, params);
      if ("error" in selected) {
        return {
          content: [{ type: "text", text: selected.error }],
          details: { ok: false, libraries: [], message: selected.error, filters },
          isError: true,
        };
      }
      const needle = params.query?.trim().toLowerCase() ?? "";
      const libraries: MemoryListLibrary[] = [];
      for (const { location, store } of selected) {
        try {
          const state = await store.read();
          const entries: ListedMemory[] = [];
          for (const entry of state.entries) {
            if (params.category !== undefined && entry.type !== params.category) continue;
            const description = entry.description ?? defaultDescription(entry.body);
            if (
              needle !== "" &&
              !`${entry.name}\n${description}\n${entry.body}`.toLowerCase().includes(needle)
            )
              continue;
            const file = (entry as typeof entry & { file: string }).file;
            entries.push({
              location,
              name: entry.name,
              type: entry.type,
              description,
              ...(entry.createdAt === undefined ? {} : { createdAt: entry.createdAt }),
              ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
              file,
            });
          }
          libraries.push({
            location,
            path: state.path,
            entries,
            totalEntries: state.entries.length,
            invalid: state.invalid.length,
          });
        } catch (error) {
          libraries.push({
            location,
            path: store.dir,
            entries: [],
            totalEntries: 0,
            invalid: 0,
            error: `Cannot read ${store.dir}: ${String(error)}`,
          });
        }
      }
      const filtered = filtersEntries(filters);
      const message = libraries.map((library) => renderLibrary(library, filtered)).join("\n\n");
      const hasUsableLibrary = libraries.some((library) => library.error === undefined);
      return {
        content: [{ type: "text", text: message }],
        details: { ok: hasUsableLibrary, libraries, message, filters },
        ...(hasUsableLibrary ? {} : { isError: true }),
      };
    },
  };
}

async function selectLibraries(
  domainStores: DomainStores,
  ctx: ExtensionContext,
  params: ListMemoriesParams,
): Promise<Array<{ location: MemoryLocation; store: EntryStore }> | { error: string }> {
  if (params.scope === undefined) return domainStores.resolveAll(ctx);
  const location: MemoryLocation =
    params.scope === "global" ? "global" : params.domain?.trim() || "self";
  const resolved = await domainStores.resolve(ctx, location);
  if (!resolved.ok) return { error: resolved.message };
  return [{ location, store: resolved.value.store }];
}

function locationLabel(location: MemoryLocation): string {
  return location === "global"
    ? "Global memory"
    : location === "self"
      ? "This project (self domain)"
      : `Domain ${location}`;
}

function filtersEntries(filters: ListMemoriesFilters): boolean {
  return filters.category !== undefined || (filters.query?.trim() ?? "") !== "";
}

function libraryHeader(library: MemoryListLibrary, filtered: boolean): string {
  const matched = library.entries.length;
  const total = library.totalEntries;
  const count =
    total === 0
      ? "0 entries"
      : filtered
        ? `${matched} of ${total} ${total === 1 ? "entry" : "entries"}`
        : `${total} ${total === 1 ? "entry" : "entries"}`;
  const invalid = library.invalid > 0 ? `, ${library.invalid} invalid files` : "";
  return `${locationLabel(library.location)} (${library.path}) — ${count}${invalid}`;
}

function renderLibrary(library: MemoryListLibrary, filtered: boolean): string {
  const label = locationLabel(library.location);
  if (library.error !== undefined) return `${label}: unavailable (${library.error})`;
  const body =
    library.entries.length === 0
      ? library.totalEntries > 0
        ? "(no matches)"
        : "(empty)"
      : library.entries.map(renderEntry).join("\n");
  return `${libraryHeader(library, filtered)}\n${body}`;
}

function renderEntry(entry: ListedMemory): string {
  const created = formatDate(entry.createdAt) ?? entry.createdAt ?? "unknown";
  const updated = formatDate(entry.modifiedAt) ?? entry.modifiedAt ?? created;
  return `- [${entry.type}] ${entry.name} — ${entry.description} (created ${created} · updated ${updated})`;
}

function renderCardLines(details: ListMemoriesDetails): string[] {
  const lines: string[] = [];
  const filtered = filtersEntries(details.filters);
  if (details.filters.query !== undefined && details.filters.query.trim() !== "")
    lines.push(`Query: ${details.filters.query.trim()}`);
  details.libraries.forEach((library, index) => {
    if (index > 0) lines.push("");
    if (library.error !== undefined) {
      lines.push(`${library.location}: unavailable (${library.error})`);
      return;
    }
    lines.push(libraryHeader(library, filtered));
    if (library.entries.length === 0) {
      lines.push(library.totalEntries > 0 ? "(no matches)" : "(empty)");
      return;
    }
    for (const entry of library.entries) {
      const created = formatDate(entry.createdAt) ?? entry.createdAt ?? "unknown";
      const updated = formatDate(entry.modifiedAt) ?? entry.modifiedAt ?? created;
      lines.push(`- [${entry.type}] ${entry.name} — ${entry.description}`);
      lines.push(`  created ${created} · updated ${updated}`);
      lines.push(`  file: ${entry.file}`);
    }
  });
  return lines;
}
